import { useSearchParams } from "react-router-dom";
import { ErrorNote, PageHeader, Skeleton, Tabs, Unavailable } from "../components/ui";
import { IconLock } from "../components/icons";
import { FileBrowser } from "../files/FileBrowser";
import { normZones } from "../files/fs";
import { CleanupView, StorageView, TrashView } from "../files/Storage";
import { useApi } from "../hooks";
import { useTabParam } from "../tabs";
import { cx } from "../util";

const TABS = ["fichiers", "corbeille", "stockage"] as const;

export function useZones() {
  const r = useApi<unknown>("/api/files/zones");
  return { ...r, zones: normZones(r.data) };
}

export function FichiersPage() {
  const [tab, setTab] = useTabParam(TABS, "fichiers");
  const { zones, error, loading, unavailable, reload } = useZones();
  const [params, setParams] = useSearchParams();
  const zoneId = params.get("zone");
  const zone = zones.find((z) => z.id === zoneId) ?? zones[0];

  return (
    <div className="page">
      <PageHeader eyebrow="Système" title="Fichiers" sub="Les fichiers des cellules. Rien n'est supprimé pour de bon : tout passe par la corbeille." />
      <Tabs
        label="Sections des fichiers"
        active={tab}
        onChange={setTab}
        tabs={[
          { id: "fichiers", label: "Fichiers" },
          { id: "corbeille", label: "Corbeille" },
          { id: "stockage", label: "Stockage" },
        ]}
      />
      <div role="tabpanel" aria-labelledby={`tab-${tab}`} className="stack">
        {tab === "fichiers" && (
          <>
            {loading && !zones.length && <Skeleton h={300} r={20} />}
            {unavailable ? <Unavailable what="Navigation dans les fichiers des cellules (fonction files)." /> : error && <ErrorNote error={error} onRetry={() => void reload()} />}
            {zones.length > 0 && (
              <>
                <div className="pills" role="group" aria-label="Zones">
                  {zones.map((z) => (
                    <button
                      key={z.id}
                      type="button"
                      className={cx("pill", zone?.id === z.id && "is-on")}
                      aria-pressed={zone?.id === z.id}
                      onClick={() => {
                        const p = new URLSearchParams(params);
                        p.set("zone", z.id);
                        setParams(p, { replace: true });
                      }}
                    >
                      {!z.write && <IconLock size={13} />}
                      {z.label}
                    </button>
                  ))}
                </div>
                {zone && <FileBrowser key={zone.id} zone={zone} zones={zones} />}
              </>
            )}
          </>
        )}
        {tab === "corbeille" && <TrashView />}
        {tab === "stockage" && (
          <>
            <StorageView />
            <h2 className="h2">Nettoyages guidés</h2>
            <CleanupView />
          </>
        )}
      </div>
    </div>
  );
}
