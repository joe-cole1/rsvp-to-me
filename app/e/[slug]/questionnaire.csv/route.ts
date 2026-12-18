import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { formatCsvTimestamp } from "@/lib/csv";
import { csvResponse, loadCsvExport } from "../csv-export";

export async function GET(_req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const event = await loadCsvExport(slug);
  if (event instanceof NextResponse) return event;

  const [submissions, rsvps] = await Promise.all([
    db.questionnaireSubmission.findMany({
      where: { eventId: event.eventId },
      select: {
        respondentName: true,
        updatedAt: true,
        answers: { select: { rsvpFieldId: true, value: true } },
      },
      orderBy: { createdAt: "asc" },
    }),
    db.rSVP.findMany({
      where: { eventId: event.eventId, responded: true, answers: { some: {} } },
      select: {
        guestName: true,
        updatedAt: true,
        answers: { select: { rsvpFieldId: true, value: true } },
      },
      orderBy: { createdAt: "asc" },
    }),
  ]);

  const row = (
    name: string,
    source: string,
    entry: (typeof submissions | typeof rsvps)[number]
  ) => [
    name,
    source,
    formatCsvTimestamp(entry.updatedAt, event.timezone),
    ...event.answerCells(entry.answers),
    entry.updatedAt.toISOString(),
  ];
  return csvResponse(
    `${slug}-questionnaire.csv`,
    [
      "Name",
      "Source",
      `Submitted (${event.timezone})`,
      ...event.questionHeaders,
      "Submitted (UTC)",
    ],
    [
      ...submissions.map((entry) => row(entry.respondentName, "Event page", entry)),
      ...rsvps.map((entry) => row(entry.guestName, "RSVP", entry)),
    ]
  );
}
