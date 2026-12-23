// @vitest-environment jsdom
// Root cause: the confirmation for turning SMS off reused the word from the success
// message as its button, so the button said "disabled" instead of what it does.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SmsTab } from "@/app/(app)/admin/tabs/SmsTab";
import { useAdminAction } from "@/app/(app)/admin/tabs/useAdminAction";
import { useDeliveryChange } from "@/app/(app)/admin/tabs/useDeliveryChange";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import { APP_SHELL_THEME } from "@/lib/theme";
import de from "@/messages/de-DE.json";
import en from "@/messages/en-US.json";
import es from "@/messages/es-ES.json";
import nl from "@/messages/nl-NL.json";

const m = vi.hoisted(() => ({ preview: vi.fn(), configure: vi.fn(), feedback: vi.fn() }));
vi.mock("@/app/actions/gateways", () => ({
  previewDelivery: m.preview,
  configureGateway: m.configure,
}));
function Harness() {
  const { confirm, dialog } = useConfirm(APP_SHELL_THEME);
  return (
    <>
      <SmsTab
        config={{ sms_enabled: "true" }}
        setConfig={vi.fn()}
        saveDelivery={useDeliveryChange(confirm)}
        action={useAdminAction(m.feedback)}
        setFeedback={m.feedback}
      />
      {dialog}
    </>
  );
}
beforeEach(() => {
  m.feedback.mockReset();
  m.preview.mockReset().mockResolvedValue({ blocked: 0, revision: "r" });
  m.configure.mockReset().mockResolvedValue({ ok: true });
});
afterEach(cleanup);

it.each([
  ["en-US", en, "Turn off SMS", "SMS notifications disabled."],
  ["de-DE", de, "SMS deaktivieren", "SMS-Benachrichtigungen deaktiviert."],
  ["es-ES", es, "Desactivar SMS", "Notificaciones por SMS desactivadas."],
  ["nl-NL", nl, "Sms uitschakelen", "Sms-meldingen zijn uitgeschakeld."],
] as const)(
  "names the action in %s and keeps the success message",
  async (locale, messages, label, done) => {
    render(
      <NextIntlClientProvider locale={locale} messages={messages} timeZone="UTC">
        <Harness />
      </NextIntlClientProvider>
    );
    fireEvent.click(screen.getByRole("switch"));
    const dialog = await screen.findByRole("dialog");
    expect(m.configure).not.toHaveBeenCalled();
    expect(within(dialog).queryByRole("button", { name: messages.Ui.Admin.disabled })).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: label }));
    await waitFor(() =>
      expect(m.feedback).toHaveBeenLastCalledWith({ type: "success", message: done })
    );
    expect(m.configure).toHaveBeenCalledWith(
      { type: "enabled", service: "sms", enabled: false },
      "r"
    );
  }
);
