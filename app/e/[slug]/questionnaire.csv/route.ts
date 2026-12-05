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
      timezone: true,
      rsvpFields: {
        select: { id: true, label: true, fieldType: true },
        orderBy: { order: "asc" },
      },
    },
  });
  if (!exportConfig) return new NextResponse("Not Found", { status: 404 });

  const [submissions, rsvps] = await Promise.all([
    db.questionnaireSubmission.findMany({
      where: { eventId: event.id },
      select: {
        respondentName: true,
        updatedAt: true,
        answers: { select: { rsvpFieldId: true, value: true } },
      },
      orderBy: { createdAt: "asc" },
    }),
    db.rSVP.findMany({
      where: { eventId: event.id, responded: true, answers: { some: {} } },
      select: {
        guestName: true,
        updatedAt: true,
        answers: { select: { rsvpFieldId: true, value: true } },
      },
      orderBy: { createdAt: "asc" },
    }),
  ]);

  // SEC-16: neutralize CSV formula injection on all respondent-controlled cells.
  const formatLocal = (date: Date) => formatCsvTimestamp(date, exportConfig.timezone);

  const questionColumns = buildQuestionnaireCsvColumns(exportConfig.rsvpFields);
  const headers = [
    "Name",
    "Source",
    `Submitted (${exportConfig.timezone})`,
    ...questionColumns.map((col) => col.header),
    "Submitted (UTC)",
  ];
  const header = `${headers.map(csvCell).join(",")}\n`;

  const combined = [
    ...submissions.map((sub) => ({
      name: sub.respondentName,
      source: "Event page",
      submittedAt: sub.updatedAt,
      answers: sub.answers,
    })),
    ...rsvps.map((rsvp) => ({
      name: rsvp.guestName,
      source: "RSVP",
      submittedAt: rsvp.updatedAt,
      answers: rsvp.answers,
    })),
  ];

  const rows = combined
    .map((entry) => {
      const answers = new Map(entry.answers.map((answer) => [answer.rsvpFieldId, answer.value]));
      return [
        csvCell(entry.name),
        csvCell(entry.source),
        csvCell(formatLocal(entry.submittedAt)),
        ...questionColumns.map((col) => csvCell(col.extract(answers))),
        csvCell(entry.submittedAt.toISOString()),
      ].join(",");
    })
    .join("\n");

  return new NextResponse(header + rows, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${slug}-questionnaire.csv"`,
    },
  });
}
