import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { CheckCircle2, Copy, Loader2, PlugZap, Rocket, Save, XCircle } from "lucide-react";

import { settingsApi } from "@/api";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input, Label, Select } from "@/components/ui/input";
import { toast } from "@/components/ui/toast";
import { messages, useT, type Messages } from "@/i18n";
import { errorMessage } from "@/lib/tauri";
import { cn } from "@/lib/utils";
import type { BrowserDefaults, BrowserMode, BrowserSettings } from "@/types/domain";

const MODES: readonly { mode: BrowserMode; title: (t: Messages) => string; description: (t: Messages) => string }[] = [
  { mode: "managed", title: (t) => t.browser.managedTitle, description: (t) => t.browser.managedDescription },
  { mode: "attach", title: (t) => t.browser.attachTitle, description: (t) => t.browser.attachDescription },
  {
    mode: "attachFirefox",
    title: (t) => t.browser.playwrightFirefoxTitle,
    description: (t) => t.browser.playwrightFirefoxDescription,
  },
  { mode: "firefoxBidi", title: (t) => t.browser.firefoxTitle, description: (t) => t.browser.firefoxDescription },
];

const CUSTOM_FIREFOX = "__custom__";

type Probe =
  | { state: "idle" }
  | { state: "busy" }
  | { state: "ok"; version: string }
  | { state: "error"; message: string };

function debugPort(endpoint: string, fallback = "9222"): string {
  try {
    return new URL(endpoint).port || fallback;
  } catch {
    return fallback;
  }
}

export function browserModeLabel(settings: BrowserSettings, t: Messages): string {
  switch (settings.mode) {
    case "managed":
      return t.browser.managedLabel;
    case "attach":
      return t.browser.attachLabel({ endpoint: settings.cdpEndpoint });
    case "attachFirefox":
      return t.browser.playwrightFirefoxLabel({ endpoint: settings.firefoxEndpoint });
    case "firefoxBidi":
      return t.browser.firefoxLabel({ endpoint: settings.firefoxBidiEndpoint });
  }
}

/** Global browser configuration: managed Chrome, the user's own Chrome (CDP) or Firefox (Playwright / BiDi). */
export function BrowserSettingsDialog({
  trigger,
  onSaved,
}: {
  trigger: ReactNode;
  onSaved?: (settings: BrowserSettings) => void;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<BrowserSettings | null>(null);
  const [defaults, setDefaults] = useState<BrowserDefaults | null>(null);
  const [probe, setProbe] = useState<Probe>({ state: "idle" });
  const [saving, setSaving] = useState(false);
  const [customFirefox, setCustomFirefox] = useState(false);

  useEffect(() => {
    if (!open) return;
    Promise.all([settingsApi.browser(), settingsApi.browserDefaults()])
      .then(([settings, defs]) => {
        setDraft(settings);
        setDefaults(defs);
        setCustomFirefox(
          settings.firefoxPath !== null && !defs.firefoxInstalls.some((i) => i.path === settings.firefoxPath),
        );
        setProbe({ state: "idle" });
      })
      .catch((error: unknown) => toast.error(errorMessage(error)));
  }, [open]);

  const update = (patch: Partial<BrowserSettings>) => {
    setDraft((d) => (d === null ? d : { ...d, ...patch }));
    setProbe({ state: "idle" });
  };

  const runProbe = async (action: () => Promise<string>) => {
    setProbe({ state: "busy" });
    try {
      setProbe({ state: "ok", version: await action() });
    } catch (error: unknown) {
      setProbe({ state: "error", message: errorMessage(error) });
    }
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    // This dialog can be nested in another form: React submit events bubble through portals.
    event.stopPropagation();
    if (draft === null) return;
    setSaving(true);
    try {
      const saved = await settingsApi.saveBrowser(draft);
      toast.success(messages().browser.saved);
      onSaved?.(saved);
      setOpen(false);
    } catch (error: unknown) {
      toast.error(errorMessage(error));
    } finally {
      setSaving(false);
    }
  };

  const chrome = draft?.chromePath ?? defaults?.chromePath ?? "chrome.exe";
  const profile = draft?.profileDir ?? defaults?.profileDir ?? "";
  const manualCommand = `"${chrome}" --remote-debugging-port=${debugPort(draft?.cdpEndpoint ?? "")} --user-data-dir="${profile}"`;
  const firefoxInstalls = defaults?.firefoxInstalls ?? [];
  const firefox = draft?.firefoxPath ?? firefoxInstalls[0]?.path ?? "firefox.exe";
  const firefoxCommand = `"${firefox}" --remote-debugging-port ${debugPort(draft?.firefoxBidiEndpoint ?? "", "9223")}`;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent className="max-h-[90vh] w-[calc(100vw-2rem)] max-w-3xl overflow-y-auto">
        <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>{t.browser.title}</DialogTitle>
            <DialogDescription>{t.browser.description}</DialogDescription>
          </DialogHeader>

          {draft === null ? (
            <Loader2 className="mx-auto size-5 animate-spin text-muted-foreground" />
          ) : (
            <>
              <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
                {MODES.map((m) => (
                  <button
                    key={m.mode}
                    type="button"
                    onClick={() => update({ mode: m.mode })}
                    className={cn(
                      "min-w-0 rounded-md border p-3 text-start text-sm break-words transition-colors",
                      draft.mode === m.mode ? "border-primary bg-accent" : "border-border hover:bg-accent/50",
                    )}
                  >
                    <p className="font-medium">{m.title(t)}</p>
                    <p className="text-xs text-muted-foreground">{m.description(t)}</p>
                  </button>
                ))}
              </div>

              {draft.mode === "attach" && (
                <div className="flex flex-col gap-3">
                  <div className="flex flex-col gap-2">
                    <Label htmlFor="cdp-endpoint">{t.browser.cdpEndpoint}</Label>
                    <Input
                      id="cdp-endpoint"
                      dir="ltr"
                      value={draft.cdpEndpoint}
                      onChange={(e) => update({ cdpEndpoint: e.target.value })}
                      placeholder="http://127.0.0.1:9222"
                    />
                  </div>

                  <label className="flex items-start gap-2 text-sm">
                    <input
                      type="checkbox"
                      className="mt-0.5 accent-primary"
                      checked={draft.autoLaunch}
                      onChange={(e) => update({ autoLaunch: e.target.checked })}
                    />
                    <span>
                      {t.browser.autoLaunch}
                      <span className="block text-xs text-muted-foreground">{t.browser.autoLaunchHint}</span>
                    </span>
                  </label>

                  <div className="flex flex-col gap-2">
                    <Label htmlFor="chrome-path">{t.browser.chromePath}</Label>
                    <Input
                      id="chrome-path"
                      dir="ltr"
                      value={draft.chromePath ?? ""}
                      onChange={(e) => update({ chromePath: e.target.value || null })}
                      placeholder={defaults?.chromePath ?? t.browser.chromePathPlaceholder}
                    />
                  </div>

                  <div className="flex flex-col gap-2">
                    <Label htmlFor="profile-dir">{t.browser.profileDir}</Label>
                    <Input
                      id="profile-dir"
                      dir="ltr"
                      value={draft.profileDir ?? ""}
                      onChange={(e) => update({ profileDir: e.target.value || null })}
                      placeholder={defaults?.profileDir ?? ""}
                    />
                    <p className="text-xs text-muted-foreground">{t.browser.profileHint}</p>
                  </div>

                  <ManualCommand command={manualCommand} />

                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={probe.state === "busy"}
                      onClick={() => void runProbe(() => settingsApi.testConnection(draft.cdpEndpoint))}
                    >
                      <PlugZap /> {t.browser.testConnection}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={probe.state === "busy"}
                      title={t.browser.openNowTitle}
                      onClick={() => void runProbe(() => settingsApi.openDebugBrowser(draft))}
                    >
                      <Rocket /> {t.browser.openNow}
                    </Button>
                    <ProbeResult probe={probe} />
                  </div>
                </div>
              )}
              {draft.mode === "firefoxBidi" && (
                <div className="flex flex-col gap-3">
                  <div className="flex flex-col gap-2">
                    <Label htmlFor="firefox-install">{t.browser.firefoxInstall}</Label>
                    <Select
                      id="firefox-install"
                      dir="ltr"
                      className="w-full min-w-0"
                      value={
                        customFirefox ? CUSTOM_FIREFOX : (draft.firefoxPath ?? firefoxInstalls[0]?.path ?? CUSTOM_FIREFOX)
                      }
                      onChange={(e) => {
                        const custom = e.target.value === CUSTOM_FIREFOX;
                        setCustomFirefox(custom);
                        update({ firefoxPath: custom ? (draft.firefoxPath ?? "") : e.target.value });
                      }}
                    >
                      {firefoxInstalls.map((install) => (
                        <option key={install.path} value={install.path}>
                          {install.label} — {install.path}
                        </option>
                      ))}
                      <option value={CUSTOM_FIREFOX}>{t.browser.firefoxCustomPath}</option>
                    </Select>
                    {(customFirefox || firefoxInstalls.length === 0) && (
                      <Input
                        dir="ltr"
                        aria-label={t.browser.firefoxInstall}
                        value={draft.firefoxPath ?? ""}
                        onChange={(e) => update({ firefoxPath: e.target.value })}
                        placeholder={t.browser.firefoxPathPlaceholder}
                      />
                    )}
                  </div>

                  <div className="flex flex-col gap-2">
                    <Label htmlFor="firefox-bidi-endpoint">{t.browser.firefoxEndpoint}</Label>
                    <Input
                      id="firefox-bidi-endpoint"
                      dir="ltr"
                      value={draft.firefoxBidiEndpoint}
                      onChange={(e) => update({ firefoxBidiEndpoint: e.target.value })}
                      placeholder="ws://127.0.0.1:9223"
                    />
                  </div>

                  <label className="flex items-start gap-2 text-sm">
                    <input
                      type="checkbox"
                      className="mt-0.5 accent-primary"
                      checked={draft.autoLaunch}
                      onChange={(e) => update({ autoLaunch: e.target.checked })}
                    />
                    <span>
                      {t.browser.firefoxAutoLaunch}
                      <span className="block text-xs text-muted-foreground">{t.browser.firefoxAutoLaunchHint}</span>
                    </span>
                  </label>

                  <p className="text-xs text-muted-foreground">{t.browser.firefoxProfileHint}</p>

                  <ManualCommand command={firefoxCommand} />

                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={probe.state === "busy"}
                      onClick={() => void runProbe(() => settingsApi.testFirefoxConnection(draft.firefoxBidiEndpoint))}
                    >
                      <PlugZap /> {t.browser.testConnection}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={probe.state === "busy"}
                      title={t.browser.openNowTitle}
                      onClick={() => void runProbe(() => settingsApi.openDebugBrowser(draft))}
                    >
                      <Rocket /> {t.browser.firefoxOpenNow}
                    </Button>
                    <ProbeResult probe={probe} />
                  </div>
                </div>
              )}
              {draft.mode === "attachFirefox" && (
                <div className="flex flex-col gap-2">
                  <Label htmlFor="firefox-endpoint">{t.browser.playwrightFirefoxEndpoint}</Label>
                  <Input
                    id="firefox-endpoint"
                    dir="ltr"
                    value={draft.firefoxEndpoint}
                    onChange={(e) => update({ firefoxEndpoint: e.target.value })}
                    placeholder="ws://127.0.0.1:9333/"
                  />
                  <p className="text-xs text-muted-foreground">
                    {t.browser.playwrightFirefoxHint({
                      install: "npm run firefox:install",
                      server: "npm run firefox:server",
                    })}
                  </p>
                </div>
              )}
            </>
          )}

          <DialogFooter>
            <Button type="submit" disabled={saving || draft === null}>
              {saving ? <Loader2 className="animate-spin" /> : <Save />} {t.common.save}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ManualCommand({ command }: { command: string }) {
  const t = useT();
  return (
    <div className="flex flex-col gap-1.5">
      <Label>{t.browser.manualLaunch}</Label>
      <div className="flex items-center gap-1 rounded-md border border-border bg-muted/40 p-2">
        <code dir="ltr" className="min-w-0 flex-1 break-all font-mono text-[11px] text-muted-foreground">
          {command}
        </code>
        <Button
          type="button"
          variant="ghost"
          size="iconSm"
          title={t.common.copy}
          onClick={() =>
            void navigator.clipboard
              .writeText(command)
              .then(() => toast.info(messages().browser.commandCopied))
              .catch((error: unknown) => toast.error(errorMessage(error)))
          }
        >
          <Copy />
        </Button>
      </div>
    </div>
  );
}

function ProbeResult({ probe }: { probe: Probe }) {
  const t = useT();
  switch (probe.state) {
    case "idle":
      return null;
    case "busy":
      return <Loader2 className="size-4 animate-spin text-muted-foreground" />;
    case "ok":
      return (
        <span className="flex items-center gap-1 text-xs text-emerald-400">
          <CheckCircle2 className="size-4" /> {t.browser.connected({ version: probe.version })}
        </span>
      );
    case "error":
      return (
        <span className="flex basis-full items-start gap-1 text-xs text-red-300">
          <XCircle className="mt-px size-4 shrink-0" /> {probe.message}
        </span>
      );
  }
}
