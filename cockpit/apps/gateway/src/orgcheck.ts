// Échéance du contrôle quotidien de l'organisation (heure locale HH:MM dans le fuseau TZ, fenêtre d'une heure).

/** Retourne le jour (AAAA-MM-JJ) si le contrôle est dû maintenant et n'a pas déjà tourné ce jour-là, sinon null. */
export function orgCheckDue(now: Date, at: string, last: string, timeZone?: string): string | null {
  const parts = new Intl.DateTimeFormat("fr-FR", { timeZone, hour: "2-digit", minute: "2-digit", year: "numeric", month: "2-digit", day: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const day = `${get("year")}-${get("month")}-${get("day")}`;
  const [hh = 7, mm = 30] = at.split(":").map(Number);
  const minutes = Number(get("hour")) * 60 + Number(get("minute"));
  const target = hh * 60 + mm;
  return last !== day && minutes >= target && minutes < target + 60 ? day : null;
}

/** Fuseau de TZ s'il est valide, sinon celui du système. */
export function orgCheckTimeZone(): string | undefined {
  const tz = process.env.TZ;
  if (!tz) return undefined;
  try { new Intl.DateTimeFormat("fr-FR", { timeZone: tz }); return tz; } catch { return undefined; }
}
