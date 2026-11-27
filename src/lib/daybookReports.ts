// Berichtsformen, die die alten Dialoge erwarten (nur Typen).
export interface BackfillReport {
  phase?: string;
  filled: number;
  skipped: number;
  count?: number;
  merged?: number;
  unreadable?: number;
  at: number;
  error?: string;
}

export interface ResetReport {
  phase?: string;
  count?: number;
  merged?: number;
  unreadable?: number;
  total?: number;
  error?: string;
  removed: number;
  rebuilt: number;
}
