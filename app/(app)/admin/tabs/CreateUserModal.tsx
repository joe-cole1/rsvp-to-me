"use client";
import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";

import { X } from "lucide-react";
import { createAdminUser } from "@/app/actions/admin";
import { APP_SHELL, APP_SHELL_THEME as T } from "@/lib/theme";
import { Dialog } from "@/components/ui/Dialog";
import { Button } from "@/components/ui/Button";
import { InlineAlert } from "@/components/ui/Feedback";
import { Field, Input, Select } from "@/components/ui/Field";
import type { AdminUser, SetAdminFeedback } from "./types";

const EMPTY_USER = { name: "", email: "", phone: "", role: "GUEST" as AdminUser["role"] };

/** Stays mounted while closed, so a dismissed draft is still there when it reopens. */
export function CreateUserModal({
  open,
  onClose,
  onCreated,
  setFeedback,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: () => void;
  setFeedback: SetAdminFeedback;
}) {
  const tr = useTranslations("Ui.Admin");
  const common = useTranslations("Ui.Common");
  const [draft, setDraft] = useState(EMPTY_USER);
  const [deliveryWarningEmail, setDeliveryWarningEmail] = useState<string | null>(null);
  const [inFlight, setInFlight] = useState(false);
  const openRef = useRef(open);
  const sessionRef = useRef(0);
  const warningCloseRef = useRef<HTMLButtonElement>(null);
  const change = (patch: Partial<typeof draft>) => setDraft((prev) => ({ ...prev, ...patch }));

  if (!open && deliveryWarningEmail !== null) {
    setDeliveryWarningEmail(null);
  }

  useEffect(() => {
    if (!open && openRef.current) {
      sessionRef.current += 1;
    }
    openRef.current = open;
  }, [open]);

  useEffect(() => {
    if (open && deliveryWarningEmail !== null) {
      warningCloseRef.current?.focus();
    }
  }, [open, deliveryWarningEmail]);

  const handleClose = () => {
    sessionRef.current += 1;
    setDeliveryWarningEmail(null);
    onClose();
  };

  const handleCreateUser = async () => {
    if (inFlight) return;
    const submitSession = sessionRef.current;
    const submittedDraft = draft;
    const submittedEmail = submittedDraft.email.trim().toLowerCase();
    setFeedback(null);
    setInFlight(true);
    try {
      const res = await createAdminUser(submittedDraft);
      const sameOpenSession = openRef.current && sessionRef.current === submitSession;
      if (res.success) {
        setDraft((current) =>
          sameOpenSession || current === submittedDraft ? EMPTY_USER : current
        );
        if (sameOpenSession) {
          if (res.welcomeEmailSent) {
            setDeliveryWarningEmail(null);
            setFeedback({ type: "success", message: tr("userCreatedAndWelcomeEmailSent") });
            onClose();
          } else {
            setDeliveryWarningEmail(submittedEmail);
          }
        } else {
          setFeedback(
            res.welcomeEmailSent
              ? { type: "success", message: tr("userCreatedAndWelcomeEmailSent") }
              : {
                  type: "warning",
                  message: tr("userCreatedWelcomeEmailFailed", { email: submittedEmail }),
                }
          );
        }
        onCreated();
      } else {
        setFeedback({ type: "error", message: res.error });
      }
    } catch {
      setFeedback({ type: "error", message: tr("failedToCreateUser") });
    } finally {
      setInFlight(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={handleClose}
      titleId="create-user-dialog-title"
      panelStyle={{
        maxWidth: "480px",
        backgroundColor: "rgba(15,9,31,0.98)",
        border: `1px solid ${APP_SHELL.cardBorder}`,
        borderRadius: APP_SHELL.cardRadius,
        padding: "24px",
        boxSizing: "border-box",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          marginBottom: "20px",
        }}
      >
        <h3
          id="create-user-dialog-title"
          style={{ margin: 0, color: APP_SHELL.textPrimary, fontSize: "18px" }}
        >
          {tr("createUser2")}
        </h3>
        <Button
          theme={T}
          variant="icon"
          onClick={handleClose}
          aria-label={tr("closeCreateUserDialog")}
        >
          <X size={20} aria-hidden="true" />
        </Button>
      </div>

      {deliveryWarningEmail !== null ? (
        <div style={{ display: "flex", flexDirection: "column" }}>
          <div id="create-user-delivery-warning">
            <InlineAlert theme={T} tone="warning">
              {tr("userCreatedWelcomeEmailFailed", { email: deliveryWarningEmail })}
            </InlineAlert>
          </div>
          <Button
            ref={warningCloseRef}
            theme={T}
            variant="primary"
            fullWidth
            aria-describedby="create-user-delivery-warning"
            onClick={handleClose}
          >
            {common("close")}
          </Button>
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column" }}>
          <Field
            theme={T}
            label={tr.rich("nameOptionalMessage", {
              part0: (chunks) => <span style={{ fontWeight: 400 }}>{chunks}</span>,
            })}
          >
            <Input
              theme={T}
              type="text"
              value={draft.name}
              onChange={(e) => change({ name: e.target.value })}
              placeholder={tr("janeSmith")}
            />
          </Field>

          <Field theme={T} label={tr("email2")}>
            <Input
              theme={T}
              type="email"
              value={draft.email}
              onChange={(e) => change({ email: e.target.value })}
              placeholder={tr("janeExampleCom")}
              required
            />
          </Field>

          <Field
            theme={T}
            label={tr.rich("phoneOptionalMessage", {
              part0: (chunks) => <span style={{ fontWeight: 400 }}>{chunks}</span>,
            })}
          >
            <Input
              theme={T}
              type="tel"
              value={draft.phone}
              onChange={(e) => change({ phone: e.target.value })}
              placeholder="+1 555 000 0000"
            />
          </Field>

          <Field theme={T} label={tr("role")}>
            <Select
              theme={T}
              value={draft.role}
              onChange={(e) => change({ role: e.target.value as AdminUser["role"] })}
            >
              <option value="GUEST">{tr("guest2")}</option>
              <option value="HOST">{tr("host2")}</option>
              <option value="ADMIN">{tr("admin2")}</option>
            </Select>
          </Field>

          <Button
            theme={T}
            variant="primary"
            fullWidth
            onClick={() => void handleCreateUser()}
            disabled={inFlight || !draft.email}
            style={{ marginTop: "4px" }}
          >
            {inFlight ? tr("creating") : tr("createUser2")}
          </Button>
        </div>
      )}
    </Dialog>
  );
}
