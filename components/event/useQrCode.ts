"use client";

import { useEffect, useState } from "react";

/**
 * A PNG data URL that encodes `url`, or null while there is none. Pass null until the
 * code is on screen: the QR library loads on first use, so visitors who never open a
 * share dialog never download it. If loading or encoding fails there is simply no code.
 */
export function useQrCode(url: string | null, width: number): string | null {
  const [code, setCode] = useState<{ url: string; dataUrl: string } | null>(null);

  useEffect(() => {
    if (!url) return;
    let cancelled = false;
    import("qrcode")
      .then(({ default: QRCode }) =>
        QRCode.toDataURL(url, {
          width,
          margin: 1,
          color: { dark: "#000000", light: "#ffffff" },
        })
      )
      .then((dataUrl) => {
        if (!cancelled) setCode({ url, dataUrl });
      })
      .catch((err) => console.error("Error generating QR code:", err));
    return () => {
      cancelled = true;
    };
  }, [url, width]);

  return url && code?.url === url ? code.dataUrl : null;
}
