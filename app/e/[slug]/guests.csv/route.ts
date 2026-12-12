import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { assertHostOrCohost } from "@/lib/auth-guards";
import { buildQuestionnaireCsvColumns } from "@/lib/rsvp-fields";
import { csvCell, formatCsvTimestamp } from "@/lib/csv";

export async function GET(_req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;

  let event;
  try {
    event = await assertHostOrCohost(slug, true);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Forbidden";
    if (msg === "Unauthorized") return new NextResponse("Unauthorized", { status: 401 });
    return new NextResponse("Forbidden", { status: 403 });
  }

  const exportConfig = await db.event.findUnique({
    where: { id: event.id },
    select: {
      rsvpEnabled: true,
      timezone: true,
      rsvpFields: {
        select: { id: true, label: true, fieldType: true },
        orderBy: { order: "asc" },
      },
    },
  });
  if (!exportConfig || exportConfig.rsvpEnabled === false) {
    return new NextResponse("Not Found", { status: 404 });
  }

  const rsvps = await db.rSVP.findMany({
    where: { eventId: event.id },
    select: {
      guestName: true,
      contacts: {
        where: { channel: { in: ["email", "sms"] } },
        select: { channel: true, destination: true },
      },
      status: true,
      plusOneCount: true,
      approved: true,
      createdAt: true,
      answers: { select: { rsvpFieldId: true, value: true } },
      checkIn: { select: { checkedInAt: true } },
    },
    orderBy: { createdAt: "asc" },
  });

  // SEC-16: guest-controlled cells (name, email, answers) go through csvCell.
  const formatLocal = (date: Date | null) => formatCsvTimestamp(date, exportConfig.timezone);

  const questionColumns = buildQuestionnaireCsvColumns(exportConfig.rsvpFields);
  const headers = [
    "Name",
    "Email",
    "Phone",
    "Status",
    "Plus Ones",
    "Approved",
    `RSVP Date (${exportConfig.timezone})`,
    `Check-In Time (${exportConfig.timezone})`,
    ...questionColumns.map((col) => col.header),
    "RSVP Date (UTC)",
    "Check-In Time (UTC)",
  ];
  const header = `${headers.map(csvCell).join(",")}\n`;
  const rows = rsvps
    .map((r) => {
      const answers = new Map(r.answers.map((answer) => [answer.rsvpFieldId, answer.value]));
      return [
        csvCell(r.guestName),
        csvCell(r.contacts.find((c) => c.channel === "email")?.destination ?? ""),
        csvCell(r.contacts.find((c) => c.channel === "sms")?.destination ?? ""),
        csvCell(r.status),
        csvCell(r.plusOneCount.toString()),
        csvCell(r.approved ? "Yes" : "No"),
        csvCell(formatLocal(r.createdAt)),
        csvCell(formatLocal(r.checkIn?.checkedInAt ?? null)),
        ...questionColumns.map((col) => csvCell(col.extract(answers))),
        csvCell(r.createdAt.toISOString()),
        csvCell(r.checkIn?.checkedInAt.toISOString() ?? ""),
      ].join(",");
    })
    .join("\n");

  return new NextResponse(header + rows, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${slug}-guests.csv"`,
    },
  });
}
