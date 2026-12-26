import type { ExternalJob } from "./types";

// Firma adları harf ve boşluk farkı gözetmeden eşleşir. Türkçede "VIP" → "vıp" olduğundan ı/i
// farkı da sayılmaz ("Kars VIP" = "kars  vip").
export const companyKey = (name: string) =>
  name.trim().replace(/\s+/g, " ").toLocaleLowerCase("tr").replace(/ı/g, "i");
// Daha önce iş verilen firmaların adları (liste en yeni işten başlar; en yeni yazılış kalır).
export const companyNames = (rows: ExternalJob[]) => {
  const names = new Map<string, string>();
  for (const { company } of rows) if (company && !names.has(companyKey(company))) names.set(companyKey(company), company);
  return [...names.values()].sort((a, b) => a.localeCompare(b, "tr"));
};
