import { Lock, Settings as SettingsIcon } from 'lucide-react';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { AccountPanel } from '@/components/daybook/AccountPanel';
import { useAppContext } from '@/hooks/useAppContext';
import { loadedBundleName } from '@/lib/updateCheck';

/**
 * Settings content of the "Einstellungen" tab (desktop sidebar item and
 * mobile tab alike). Settings persist through AppContext — the same
 * localStorage-backed config the theme uses.
 */
export function SettingsPanel() {
  const versionLabel = loadedBundleName()?.replace(/^index-/, '').replace(/\.js$/, '') ?? 'unbekannt';
  const { config, updateConfig } = useAppContext();

  return (
    <section aria-label="Einstellungen" className="space-y-3 rounded-2xl border border-border/70 bg-card p-4 sm:p-5">
      <div className="flex items-center gap-2">
        <SettingsIcon className="size-4 text-muted-foreground" aria-hidden="true" />
        <h2 className="text-base font-semibold tracking-tight">Einstellungen</h2>
      </div>
      <p className="text-xs text-muted-foreground">Darstellung und Listen dieser App.</p>

      <div className="flex items-start justify-between gap-4 rounded-xl border border-border/70 p-3">
        <div className="min-w-0 space-y-1">
          <Label htmlFor="setting-show-completed" className="text-sm font-medium">
            Erledigte anzeigen
          </Label>
          <p className="text-xs text-muted-foreground">
            Abgehakte Aufgaben bleiben durchgestrichen in Kalender und
            Aufgabenlisten sichtbar.
          </p>
        </div>
        <Switch
          id="setting-show-completed"
          checked={config.showCompleted}
          onCheckedChange={(checked) =>
            updateConfig((current) => ({ ...current, showCompleted: checked }))
          }
          aria-label="Erledigte anzeigen"
        />
      </div>

      <AccountPanel />

      <div className="flex items-center gap-2 pt-1 text-xs text-muted-foreground">
        <Lock className="size-3" aria-hidden="true" />
        Lokal zuerst — gesichert wird nur verschlüsselt.
      </div>

      {/* Die laufende Programm-Version (Runde 39): sichtbar statt stumm —
          bei Rückfragen ("läuft bei dir das neue Programm?") zählt der Hash. */}
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <SettingsIcon className="size-3" aria-hidden="true" />
        <span>
          Programm-Version: <span className="font-mono">{versionLabel}</span>
        </span>
      </div>
    </section>
  );
}
