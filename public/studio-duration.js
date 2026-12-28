export function resolveStudioDuration(selection, sourceDuration = 0) {
  const raw = selection === "source" ? Number(sourceDuration) : Number(selection);
  const fallback = Number.isFinite(raw) && raw > 0 ? raw : 60;
  return Math.max(20, Math.min(600, Math.round(fallback)));
}
