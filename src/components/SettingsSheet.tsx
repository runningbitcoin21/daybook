import { Settings } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet';
import { Switch } from '@/components/ui/switch';
import { useAppContext } from '@/hooks/useAppContext';

export interface SettingsSheetProps {
  className?: string;
}

/**
 * App settings behind the gear in the header — reachable on mobile and on the
 * desktop shell alike. Settings persist through AppContext (the same
 * localStorage-backed config the theme uses).
 */
export function SettingsSheet({ className }: SettingsSheetProps) {
  const { config, updateConfig } = useAppContext();

  return (
    <Sheet>
      <SheetTrigger asChild>
        <Button
          variant="outline"
          size="icon"
          className={className}
          aria-label="Einstellungen"
        >
          <Settings className="h-4 w-4" />
        </Button>
      </SheetTrigger>
      <SheetContent side="right" className="w-[20rem] gap-0 sm:w-[22rem]">
        <SheetHeader>
          <SheetTitle>Einstellungen</SheetTitle>
          <SheetDescription>Darstellung und Listen dieser App.</SheetDescription>
        </SheetHeader>
        <div className="space-y-4 px-4 pb-4">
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
        </div>
      </SheetContent>
    </Sheet>
  );
}
