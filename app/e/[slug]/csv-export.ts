import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { assertHostOrCohost } from "@/lib/auth-guards";
import { buildQuestionnaireCsvColumns } from "@/lib/rsvp-fields";
import { csvCell } from "@/lib/csv";

type Answer = { rsvpFieldId: string; value: string };

/**
 * Authorize a host CSV export and load what every export needs: the event's time
 * zone and its question columns. Returns the error response when refused.
 */
export async function loadCsvExport(slug: string) {
  let event;
  try {
    event = await assertHostOrCohost(slug, true);
  } catch (err) {
    return err instanceof Error && err.message === "Unauthorized"
      ? new NextResponse("Unauthorized", { status: 401 })
      : new NextResponse("Forbidden", { status: 403 });
  }

  const config = await db.event.findUnique({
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
  if (!config) return new NextResponse("Not Found", { status: 404 });

  const columns = buildQuestionnaireCsvColumns(config.rsvpFields);
  return {
    eventId: event.id,
    rsvpEnabled: config.rsvpEnabled,
    timezone: config.timezone,
    questionHeaders: columns.map((column) => column.header),
    answerCells(answers: Answer[]) {
      const byField = new Map(answers.map((answer) => [answer.rsvpFieldId, answer.value]));
      return columns.map((column) => column.extract(byField));
    },
  };
}

/** SEC-16: every cell is escaped here, because guests control most of them. */
export function csvResponse(filename: string, headers: string[], rows: string[][]) {
  const line = (cells: string[]) => cells.map(csvCell).join(",");
  return new NextResponse(`${line(headers)}\n${rows.map(line).join("\n")}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
    },
  });
}
