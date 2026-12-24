import { useWebSettings } from "../../hooks/useWebSettings";
import { normalizeLook, normalizeLookTerminal, normalizeLookTonePref } from "../../lib/look";
import { SelectField } from "./FormFields";

/// The dashboard look, kept per browser and synced with the other dashboard preferences.
export function LookSettings() {
  const { settings, update } = useWebSettings();

  return (
    <div className="mb-6 space-y-4">
      <SelectField
        label="Look"
        description="Charter restyles the whole dashboard: paper and ink, a serif for headlines. Today keeps the theme below exactly as it is."
        value={settings.look}
        onChange={(v) => update({ look: normalizeLook(v) })}
        options={[
          { value: "today", label: "Today" },
          { value: "charter", label: "Charter" },
        ]}
      />
      {settings.look === "charter" && (
        <SelectField
          label="Charter ground"
          description="Paper stays light all day. By the clock uses paper from 07:00 and the warm dark ground from 19:00."
          value={settings.lookTone}
          onChange={(v) => update({ lookTone: normalizeLookTonePref(v) })}
          options={[
            { value: "day", label: "Paper" },
            { value: "auto", label: "By the clock" },
            { value: "evening", label: "Evening" },
          ]}
        />
      )}
      {settings.look === "charter" && (
        <SelectField
          label="Charter terminal"
          description="On paper, the colours agents send are darkened to stay readable. Applies on the paper ground."
          value={settings.lookTerminal}
          onChange={(v) => update({ lookTerminal: normalizeLookTerminal(v) })}
          options={[
            { value: "dark", label: "Dark" },
            { value: "light", label: "Paper" },
          ]}
        />
      )}
    </div>
  );
}
