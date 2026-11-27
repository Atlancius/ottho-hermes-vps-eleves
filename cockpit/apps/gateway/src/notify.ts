import { env } from "./config";
import { enabled } from "./features";
import { hostd } from "./hostd";

/** Message Telegram via cockpit-hostd (fonction `notify`), best effort, jamais bloquant. */
export function notify(text: string): void {
  if (env.COCKPIT_NOTIFY === "0" || !enabled("notify")) return;
  void hostd("notify", { text: text.slice(0, 1000) }, 15_000);
}
