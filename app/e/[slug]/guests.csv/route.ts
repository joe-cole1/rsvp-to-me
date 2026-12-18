import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { formatCsvTimestamp } from "@/lib/csv";
import { eventContact } from "@/lib/rsvp-contacts";
import { csvResponse, loadCsvExport } from "../csv-export";

export async function GET(_req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const event = await loadCsvExport(slug);
  if (event instanceof NextResponse) return event;
  if (event.rsvpEnabled === false) return new NextResponse("Not Found", { status: 404 });

  const rsvps = await db.rSVP.findMany({
    where: { eventId: event.eventId },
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

  return csvResponse(
    `${slug}-guests.csv`,
    [
      "Name",
      "Email",
      "Phone",
      "Status",
      "Plus Ones",
      "Approved",
      `RSVP Date (${event.timezone})`,
      `Check-In Time (${event.timezone})`,
      ...event.questionHeaders,
      "RSVP Date (UTC)",
      "Check-In Time (UTC)",
    ],
    rsvps.map((r) => [
      r.guestName,
      eventContact(r, "email") ?? "",
      eventContact(r, "sms") ?? "",
      r.status,
      r.plusOneCount.toString(),
      r.approved ? "Yes" : "No",
      formatCsvTimestamp(r.createdAt, event.timezone),
      formatCsvTimestamp(r.checkIn?.checkedInAt ?? null, event.timezone),
      ...event.answerCells(r.answers),
      r.createdAt.toISOString(),
      r.checkIn?.checkedInAt.toISOString() ?? "",
    ])
  );
}
