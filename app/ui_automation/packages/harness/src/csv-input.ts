export type CsvRow = { rowNumber: number; values: Record<string, string> };
export type CsvParseResult = { headers: string[]; rows: CsvRow[]; secretHeaders: string[] };

function tokenize(text: string): string[][] {
  const rows: string[][] = [[]]; let cell = ""; let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]!;
    if (character === '"') {
      if (quoted && text[index + 1] === '"') { cell += '"'; index += 1; }
      else quoted = !quoted;
    } else if (character === "," && !quoted) { rows.at(-1)!.push(cell); cell = ""; }
    else if ((character === "\n" || character === "\r") && !quoted) {
      if (character === "\r" && text[index + 1] === "\n") index += 1;
      rows.at(-1)!.push(cell); cell = ""; rows.push([]);
    } else cell += character;
  }
  rows.at(-1)!.push(cell);
  return rows.filter((row) => row.some((value) => value.trim() !== ""));
}

export function parseCsvInput(input: string, options?: { requiredInputs?: string[]; secretInputs?: string[]; allowedInputs?: string[]; rejectSecrets?: boolean }): CsvParseResult {
  const rows = tokenize(input.replace(/^\ufeff/, ""));
  const headers = rows.shift() ?? [];
  if (headers.some((header) => header.trim() === "")) throw new Error("EMPTY_HEADER");
  if (new Set(headers).size !== headers.length) throw new Error("DUPLICATE_HEADER");
  const required = options?.requiredInputs ?? [];
  for (const name of required) if (!headers.includes(name)) throw new Error(`MISSING_INPUT: ${name}`);
  for (const header of headers) if (options?.allowedInputs !== undefined && !options.allowedInputs.includes(header)) throw new Error(`UNKNOWN_COLUMN: ${header}`);
  const secretHeaders = headers.filter((header) => options?.secretInputs?.includes(header) === true);
  if (options?.rejectSecrets === true && secretHeaders.length > 0) throw new Error("SECRET_INPUT_IN_CSV");
  return { headers, secretHeaders, rows: rows.map((values, index) => ({ rowNumber: index + 2, values: Object.fromEntries(headers.map((header, column) => [header, values[column] ?? ""])) })) };
}
