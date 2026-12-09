import { Readable } from "node:stream";
import { Parser } from "csv-parse";
import type { ProcessingCounts } from "./db/schema.js";

/** Apply only after a fit stage has successfully exhausted its pending leads. */
export function emptyResultCounts(stage: "company_fit" | "title_fit", fitCount: number): Partial<ProcessingCounts> {
  if (fitCount !== 0) return {};
  return {
    ...(stage === "company_fit" ? { titleFit: 0, titleNoFit: 0 } : {}),
    personalEmailDropped: 0,
    domainMismatchDropped: 0,
    domainUnverified: 0,
    qualified: 0,
  };
}

/** Read just the source header, including when every data record was rejected. */
export async function readCsvHeaders(stream: Readable): Promise<string[]> {
  const parser = stream.pipe(new Parser({ bom: true, skip_empty_lines: true, to: 1 }));
  const forwardError = (error: Error) => parser.destroy(error);
  stream.on("error", forwardError);
  try {
    for await (const record of parser as AsyncIterable<string[]>) return record.map((header) => header.trim());
    return [];
  } finally {
    parser.destroy();
    stream.destroy();
    stream.off("error", forwardError);
  }
}
