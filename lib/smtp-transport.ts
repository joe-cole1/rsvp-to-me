import nodemailer, { type SMTPTransportOptions } from "nodemailer";
import SMTPConnection from "nodemailer/lib/smtp-connection";
import { createConnection } from "node:net";
import type { Readable } from "node:stream";

export type SmtpTransportConfig = {
  host?: string;
  port: number;
  secure: boolean;
  user?: string;
  pass?: string;
};

export type SmtpTransportOptions = {
  signal?: AbortSignal;
  requireTls?: boolean;
  timeouts?: boolean;
  disableExternalAccess?: boolean;
};

const PASSWORD_AUTH_METHODS = ["PLAIN", "LOGIN", "CRAM-MD5"] as const;

type CodedError = Error & { code?: string; command?: string };
type InternalSmtpConnection = SMTPConnection & {
  secure?: boolean;
  allowsAuth?: boolean;
  authenticated?: boolean;
  _supportedAuth?: string[];
};
type MailMessageLike = {
  message: {
    getEnvelope: () => { from: string | false; to: string[] };
    messageId: () => string;
    createReadStream: () => Readable;
  };
};
type VerifyCallback = (err: Error | null, success?: boolean) => void;
type SendCallback = (err: Error | null, info?: Record<string, unknown>) => void;
type InternalTransporter = {
  name?: string;
  verify?: (callback?: VerifyCallback) => Promise<boolean> | void;
  send?: (mail: MailMessageLike, callback: SendCallback) => void;
};

function codedError(message: string, code: string, command: string): CodedError {
  const error = new Error(message) as CodedError;
  error.code = code;
  error.command = command;
  return error;
}

function createAbortError(signal: AbortSignal): CodedError {
  const reason = signal.reason;
  if (reason instanceof Error) return reason as CodedError;
  return codedError("SMTP operation aborted", "ECONNECTION", "CONN");
}

function connectAuthenticated(
  smtpConfig: SmtpTransportConfig,
  connOptions: SMTPTransportOptions,
  activeConnections: Set<SMTPConnection>,
  signal: AbortSignal | undefined,
  onReady: (
    err: Error | null,
    connection: InternalSmtpConnection | null,
    finish: (err: Error | null, callback: () => void) => void
  ) => void
) {
  let returned = false;
  let connection: InternalSmtpConnection | null = null;
  const finish = (err: Error | null, callback: () => void) => {
    if (returned) return;
    returned = true;
    signal?.removeEventListener("abort", onAbort);
    if (connection) {
      activeConnections.delete(connection);
      if (err) connection.close();
    }
    callback();
  };
  const onAbort = () => {
    const abortErr = signal
      ? createAbortError(signal)
      : codedError("Aborted", "ECONNECTION", "CONN");
    finish(abortErr, () => onReady(abortErr, null, finish));
  };

  if (signal) {
    if (signal.aborted) {
      setImmediate(onAbort);
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
  }

  const startConnection = (extra: Record<string, unknown>) => {
    if (returned) {
      const sock = extra.connection as { destroy?: () => void } | undefined;
      sock?.destroy?.();
      return;
    }
    const conn = new SMTPConnection({ ...connOptions, ...extra }) as InternalSmtpConnection;
    connection = conn;
    activeConnections.add(conn);
    conn.once("error", (err: Error) => {
      finish(err, () => onReady(err, null, finish));
    });
    conn.once("end", () => {
      if (!returned) {
        const closedErr = codedError("Connection closed", "ECONNECTION", "CONN");
        finish(closedErr, () => onReady(closedErr, null, finish));
      }
    });
    conn.connect((err?: Error | null) => {
      if (returned) return;
      if (err) {
        finish(err, () => onReady(err, null, finish));
        return;
      }
      if (!conn.secure) {
        const tlsErr = codedError("TLS is required before SMTP authentication", "ETLS", "STARTTLS");
        finish(tlsErr, () => onReady(tlsErr, null, finish));
        return;
      }
      const supportedAuth = Array.isArray(conn._supportedAuth)
        ? conn._supportedAuth.map((method) => String(method).toUpperCase())
        : [];
      const selectedMethod = PASSWORD_AUTH_METHODS.find((method) => supportedAuth.includes(method));
      if (!conn.allowsAuth || !selectedMethod) {
        const authErr = codedError(
          "SMTP server does not advertise a password authentication mechanism",
          "EAUTH",
          "AUTH"
        );
        finish(authErr, () => onReady(authErr, null, finish));
        return;
      }
      conn.login(
        { user: smtpConfig.user!, pass: smtpConfig.pass ?? "", method: selectedMethod },
        (loginErr?: Error | null) => {
          if (returned) return;
          if (loginErr || !conn.authenticated) {
            const authErr =
              loginErr ?? codedError("SMTP authentication did not complete", "EAUTH", "AUTH");
            finish(authErr, () => onReady(authErr, null, finish));
            return;
          }
          onReady(null, conn, finish);
        }
      );
    });
  };

  if (signal) {
    const socket = createConnection({ host: smtpConfig.host!, port: smtpConfig.port, signal });
    const onSocketError = (err: Error) => {
      finish(err, () => onReady(err, null, finish));
    };
    socket.once("error", onSocketError);
    socket.once("connect", () => {
      socket.removeListener("error", onSocketError);
      startConnection({ connection: socket });
    });
  } else {
    startConnection({});
  }
}

export function createSmtpTransport(
  smtpConfig: SmtpTransportConfig,
  opts: SmtpTransportOptions = {}
) {
  if (!smtpConfig.host) return null;
  const authenticated = Boolean(smtpConfig.user);
  const options: SMTPTransportOptions = {
    host: smtpConfig.host,
    port: smtpConfig.port,
    secure: smtpConfig.secure,
    auth: authenticated ? { user: smtpConfig.user, pass: smtpConfig.pass } : undefined,
  };
  if (authenticated || opts.requireTls) {
    options.requireTLS = !smtpConfig.secure;
  }
  if (opts.timeouts) {
    options.connectionTimeout = 10_000;
    options.greetingTimeout = 10_000;
    options.socketTimeout = 15_000;
  }
  if (opts.disableExternalAccess) {
    options.disableFileAccess = true;
    options.disableUrlAccess = true;
  }
  if (opts.signal) {
    const signal = opts.signal;
    // Non-pooled Nodemailer.close() does not close an active SMTP connection.
    // Own its underlying socket so abort also stops DATA and TLS upgrades.
    // Nodemailer still performs implicit TLS / STARTTLS and certificate checks.
    options.getSocket = (_options, callback) => {
      const socket = createConnection({ host: smtpConfig.host!, port: smtpConfig.port, signal });
      socket.once("error", callback);
      socket.once("connect", () => {
        socket.removeListener("error", callback);
        callback(null, { connection: socket });
      });
    };
  }

  const transport = nodemailer.createTransport(options);
  const inner =
    transport && typeof transport === "object" && "transporter" in transport
      ? (transport.transporter as unknown as InternalTransporter | undefined)
      : undefined;
  if (!authenticated || inner?.name !== "SMTP") {
    return transport;
  }

  const connOptions: SMTPTransportOptions = { ...options };
  delete connOptions.getSocket;
  const activeConnections = new Set<SMTPConnection>();
  const originalClose = transport.close.bind(transport);

  inner.verify = (callback?: VerifyCallback) => {
    const run = (done: VerifyCallback) => {
      connectAuthenticated(
        smtpConfig,
        connOptions,
        activeConnections,
        opts.signal,
        (err, conn, finish) => {
          if (err || !conn) {
            done(err ?? codedError("SMTP verification failed", "ECONNECTION", "CONN"));
            return;
          }
          finish(null, () => {
            conn.quit();
            done(null, true);
          });
        }
      );
    };
    if (typeof callback === "function") {
      run(callback);
      return;
    }
    return new Promise<boolean>((resolve, reject) => {
      run((err, ok) => (err ? reject(err) : resolve(Boolean(ok))));
    });
  };

  inner.send = (mail: MailMessageLike, callback: SendCallback) => {
    connectAuthenticated(
      smtpConfig,
      connOptions,
      activeConnections,
      opts.signal,
      (err, conn, finish) => {
        if (err || !conn) {
          callback(err ?? codedError("SMTP send failed", "ECONNECTION", "CONN"));
          return;
        }
        const envelope = mail.message.getEnvelope();
        const messageId = mail.message.messageId();
        conn.send(
          envelope,
          mail.message.createReadStream(),
          (sendErr?: Error | null, info?: unknown) => {
            if (sendErr) {
              finish(sendErr, () => callback(sendErr));
              return;
            }
            const record =
              info && typeof info === "object" ? (info as Record<string, unknown>) : {};
            finish(null, () => {
              conn.quit();
              callback(null, {
                ...record,
                envelope: { from: envelope.from, to: envelope.to },
                messageId,
              });
            });
          }
        );
      }
    );
  };

  transport.close = () => {
    for (const conn of activeConnections) conn.close();
    activeConnections.clear();
    originalClose();
  };

  return transport;
}
