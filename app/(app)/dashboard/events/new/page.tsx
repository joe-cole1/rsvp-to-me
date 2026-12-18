import { getRequestTranslator } from "@/i18n/server";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { createEvent } from "@/app/actions/createEvent";
import LocationSelector from "@/components/event/LocationSelector";
import { APP_SHELL, APP_SHELL_THEME as T } from "@/lib/theme";
import { getSessionUser } from "@/lib/session-user";
import { EVENT_TIMEZONE_OPTIONS } from "@/lib/event-timezones";
import { AppCard } from "@/components/ui/AppPrimitives";
import { Button } from "@/components/ui/Button";
import { Field, Input, Select, Textarea } from "@/components/ui/Field";
import { CaptchaForm } from "@/components/ui/CaptchaForm";
import { NewEventOptionsSection } from "@/components/dashboard/NewEventOptionsSection";

export async function generateMetadata(): Promise<Metadata> {
  const tr = await getRequestTranslator();
  return { title: tr("Ui.Dashboard.newEventMetadataTitle") };
}

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <AppCard
      style={{
        padding: "20px",
        marginBottom: "14px",
      }}
    >
      <h2
        style={{
          fontSize: "14px",
          fontWeight: 700,
          color: APP_SHELL.textMuted,
          textTransform: "none",
          letterSpacing: "0.02em",
          marginBottom: "16px",
        }}
      >
        {title}
      </h2>
      {children}
    </AppCard>
  );
}

export default async function NewEventPage() {
  const tr = await getRequestTranslator();

  const sessionUser = await getSessionUser();
  if (!sessionUser || sessionUser.role === "GUEST") redirect("/auth/sign-in");

  return (
    <div style={{ maxWidth: "480px", margin: "0 auto", padding: "32px 16px 80px" }}>
      <CaptchaForm action={createEvent} captchaAction="event_create">
        <Card title={tr("Ui.Dashboard.eventDetails")}>
          <Field theme={T} label={tr("Ui.Dashboard.eventName")} style={{ marginBottom: "14px" }}>
            <Input
              theme={T}
              name="title"
              required
              placeholder={tr("Ui.Dashboard.wineNightAtJaneS")}
            />
          </Field>
          <Field theme={T} label={tr("Ui.Dashboard.description")} style={{ marginBottom: "14px" }}>
            <Textarea
              theme={T}
              name="description"
              placeholder={tr("Ui.Dashboard.comeHangOutBringABottleToShare")}
              rows={3}
            />
          </Field>
        </Card>

        <Card title={tr("Ui.Dashboard.dateTime")}>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "12px" }}>
            <Field theme={T} label={tr("Ui.Dashboard.date")} style={{ marginBottom: "14px" }}>
              <Input theme={T} name="startDate" type="date" required />
            </Field>
            <Field theme={T} label={tr("Ui.Dashboard.time")} style={{ marginBottom: "14px" }}>
              <Input theme={T} name="startTime" type="time" required />
            </Field>
          </div>
          <Field theme={T} label={tr("Ui.Dashboard.timezone")} style={{ marginBottom: "14px" }}>
            <Select theme={T} name="timezone">
              {EVENT_TIMEZONE_OPTIONS.map(({ value, labelKey }) => (
                <option key={value} value={value}>
                  {tr(labelKey)}
                </option>
              ))}
            </Select>
          </Field>
        </Card>

        <Card title={tr("Ui.Dashboard.location")}>
          <LocationSelector />
        </Card>

        <NewEventOptionsSection />

        <Button theme={T} variant="primary" type="submit" fullWidth>
          {tr("Ui.Dashboard.createEvent")}
        </Button>
      </CaptchaForm>
    </div>
  );
}
