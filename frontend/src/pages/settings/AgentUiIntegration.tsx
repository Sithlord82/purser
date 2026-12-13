import { useAgentUi } from "../../agent-ui/AgentProvider";
import { useIsAdmin } from "../../lib/useIsAdmin";
import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import type { AgentSettings } from "../../agent-ui/types";
import { AgentGroup, AgentIcon, type AgentPresence } from "../../agent-ui/AgentGroup";
import { Button, Card, ErrorText, Input } from "../../components/ui";
import { relativeTime } from "../../lib/relativeTime";
import { cn } from "../../lib/utils";

export const MATERIAL_NAME = /^[a-z0-9_]{1,64}$/;
const suggestions = ["smart_toy", "terminal", "memory", "psychology", "rocket_launch"];

function SettingRow({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="grid min-w-0 gap-2 sm:grid-cols-[9rem_minmax(0,1fr)] sm:gap-4">
      <div className="pt-1 text-sm font-semibold">{label}</div>
      <div className="min-w-0 space-y-1">{children}</div>
    </div>
  );
}
const help = "text-xs leading-5 text-muted-foreground";

export function AgentSettingsForm({
  settings,
  agent,
  isAdmin,
  onSave,
  onConnect,
}: {
  settings: AgentSettings;
  agent: AgentPresence;
  isAdmin: boolean;
  onSave: (settings: AgentSettings) => Promise<void>;
  onConnect: (anchor: HTMLElement) => void;
}) {
  const id = useId();
  const [enabled, setEnabled] = useState(settings.enabled);
  const [name, setName] = useState(settings.customName);
  const [material, setMaterial] = useState(settings.icon != null);
  const [icon, setIcon] = useState(settings.icon ?? "");
  const [expiry, setExpiry] = useState(String(settings.expireDays));
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => setEnabled(settings.enabled), [settings.enabled]);
  useEffect(() => setName(settings.customName), [settings.customName]);
  useEffect(() => {
    setMaterial(settings.icon != null);
    setIcon(settings.icon ?? "");
  }, [settings.icon]);
  useEffect(() => setExpiry(String(settings.expireDays)), [settings.expireDays]);

  const expiryValid = /^\d+$/.test(expiry) && Number(expiry) >= 1 && Number(expiry) <= 90;
  const invalidIcon = material && !MATERIAL_NAME.test(icon);
  const dirty = enabled !== settings.enabled || name !== settings.customName ||
    (material ? icon : null) !== settings.icon || expiry !== String(settings.expireDays);
  const lastHeard = relativeTime(agent.lastHeardAt);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!isAdmin || !dirty || !expiryValid || name.length > 40 || invalidIcon || saving) return;
    setSaving(true);
    setError(undefined);
    setSaved(false);
    try {
      await onSave({ enabled, customName: name, icon: material ? icon : null, expireDays: Number(expiry) });
      setSaved(true);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not save agent settings.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="space-y-3" aria-labelledby={`${id}-heading`}>
      <h2 id={`${id}-heading`} className="text-lg font-semibold">Agent Purser UI integration</h2>
      <Card>
        <form onSubmit={(event) => void submit(event)} className="space-y-4">
          <fieldset disabled={!isAdmin || saving} onChange={() => { setError(undefined); setSaved(false); }} className="min-w-0 space-y-4">
            <SettingRow label={<label htmlFor={`${id}-enabled`}>Show agent tools</label>}>
              <button
                id={`${id}-enabled`}
                type="button"
                role="switch"
                aria-checked={enabled}
                aria-describedby={`${id}-enabled-help`}
                className={cn(
                  "inline-flex h-5 w-9 items-center rounded-full p-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-70",
                  enabled ? "justify-end bg-primary" : "justify-start bg-muted-foreground",
                )}
                onClick={() => { setEnabled(!enabled); setSaved(false); }}
              >
                <span aria-hidden="true" className="size-4 rounded-full bg-card" />
              </button>
              <p id={`${id}-enabled-help`} className={help}>
                Off hides the agent group from every page. Your agent’s token keeps its access.
              </p>
            </SettingRow>
            <SettingRow label={<label htmlFor={`${id}-name`}>Custom name</label>}>
              <Input
                id={`${id}-name`}
                className="max-w-64 placeholder:text-muted-foreground"
                placeholder="Agent"
                maxLength={40}
                aria-describedby={`${id}-name-help`}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
              <p id={`${id}-name-help`} className={help}>Shown on every agent button. Left empty, it is “Agent”.</p>
            </SettingRow>
            <SettingRow label="Icon">
              <div role="radiogroup" aria-label="Agent icon" className="space-y-2">
                <label className="flex w-fit items-center gap-2 text-sm">
                  <input type="radio" name={`${id}-icon`} checked={!material} onChange={() => setMaterial(false)} />
                  <AgentIcon small />
                  Purser robot (default)
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  <label className="flex items-center gap-2 text-sm">
                    <input type="radio" name={`${id}-icon`} checked={material} onChange={() => setMaterial(true)} />
                    <AgentIcon small iconUrl={agent.iconUrl} />
                    Material icon
                  </label>
                  <Input
                    aria-label="Material icon name"
                    aria-describedby={`${id}-icon-help`}
                    aria-invalid={material && !!icon && invalidIcon || undefined}
                    className="h-8 w-40 font-mono text-xs"
                    placeholder="smart_toy"
                    maxLength={64}
                    disabled={!material}
                    value={icon}
                    onChange={(event) => setIcon(event.target.value)}
                  />
                </div>
              </div>
              <div className="flex flex-wrap gap-1.5 sm:pl-5" aria-label="Material icon suggestions">
                {suggestions.map((suggestion) => (
                  <Button
                    key={suggestion}
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 font-mono"
                    aria-pressed={material && icon === suggestion}
                    onClick={() => { setMaterial(true); setIcon(suggestion); setError(undefined); setSaved(false); }}
                  >
                    {suggestion}
                  </Button>
                ))}
              </div>
              <p id={`${id}-icon-help`} className={help}>
                Any icon name from Google’s Material Symbols. Purser downloads that one icon when you save and keeps it, so pages never call out for it.
              </p>
              {material && icon && invalidIcon && <ErrorText>Use lowercase letters, numbers, and underscores for the icon name.</ErrorText>}
            </SettingRow>
            <SettingRow label="Queue">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <label htmlFor={`${id}-expiry`}>Unanswered items expire after</label>
                <Input
                  id={`${id}-expiry`}
                  className="h-8 w-18 text-right"
                  type="number"
                  min={1}
                  max={90}
                  step={1}
                  required
                  aria-invalid={!expiryValid || undefined}
                  value={expiry}
                  onChange={(event) => setExpiry(event.target.value)}
                />
                <span>days</span>
              </div>
              <p className={help}>Applies to questions and requests your agent has not picked up.</p>
              {!expiryValid && <ErrorText>Enter a whole number from 1 to 90 days.</ErrorText>}
            </SettingRow>
          </fieldset>
          <SettingRow label="Preview">
            {enabled ? (
              <>
                <AgentGroup
                  agent={{ ...agent, state: "connected", name: name.trim() || "Agent", iconUrl: material ? agent.iconUrl : null }}
                  activity={{ claimed: 0, answeredUnseen: 0 }}
                  expireDays={Number(expiry)}
                />
                {material && icon !== settings.icon && <p className={help}>The icon updates after you save.</p>}
              </>
            ) : <p className={help}>Agent tools are hidden.</p>}
          </SettingRow>
          <div className="space-y-4 border-t border-border pt-4">
            <SettingRow label="Your agent">
              <p className={help}>
                {lastHeard ? (
                  <>
                    Last heard from {lastHeard}{agent.tokenName && <>, with the token <strong className="text-foreground">{agent.tokenName}</strong></>}.
                    {" "}Your agent connects when it runs; nothing here keeps it connected.
                  </>
                ) : "No agent has connected yet."}
              </p>
              <Button type="button" size="sm" variant="outline" onClick={(event) => onConnect(event.currentTarget)}>
                Show connect steps
              </Button>
            </SettingRow>
          </div>
          {error && <ErrorText>{error}</ErrorText>}
          {saved && <p role="status" className="text-sm text-success">Agent settings saved.</p>}
          {isAdmin && (
            <div className="flex justify-end">
              <Button type="submit" size="sm" disabled={!dirty || !expiryValid || name.length > 40 || invalidIcon || saving}>
                {saving ? "Saving…" : "Save"}
              </Button>
            </div>
          )}
        </form>
      </Card>
    </section>
  );
}

export default function AgentUiIntegration() {
  const integration = useAgentUi();
  const isAdmin = useIsAdmin();
  if (integration?.settingsError) return <ErrorText>{integration.settingsError.message}</ErrorText>;
  if (!integration?.settings || !integration.summary) return <p role="status" className={help}>Loading agent settings…</p>;
  const settings = integration.settings;
  return (
    <AgentSettingsForm
      settings={settings}
      agent={integration.summary.agent}
      isAdmin={isAdmin}
      onConnect={integration.showConnect}
      onSave={(next) => integration.saveSettings({
        ...(settings.enabled !== next.enabled ? { enabled: next.enabled } : {}),
        ...(settings.customName !== next.customName ? { customName: next.customName } : {}),
        ...(settings.icon !== next.icon ? { icon: next.icon } : {}),
        ...(settings.expireDays !== next.expireDays ? { expireDays: next.expireDays } : {}),
      })}
    />
  );
}
