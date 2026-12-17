import { Brain } from "lucide-react";
import type { ThoughtOption } from "../lib/modelThoughtOption.js";
import { t } from "../i18n/messages.js";

/** ZCode ComposerModelMenu / ComposerEffortHeading。唯一档位只读，多档未指定时不把第一档显示为当前选择。 */
export function ComposerThoughtLevelControl({ option, label, onChange }: {
  option: ThoughtOption;
  label: string;
  onChange(value: string): void;
}) {
  const { options, currentValue } = option;
  const index = options.findIndex((entry) => entry.value === currentValue);
  const title = t("chat.toolbar.thoughtLevel.label");
  const adjustable = options.length > 1;
  return (
    <div className="shrink-0 px-2 py-1.5">
      <div className="flex min-h-6 items-center gap-2 text-ui-caption">
        <Brain className="size-4 shrink-0 text-foreground-subtle" strokeWidth={1.7} aria-hidden />
        <span className="shrink-0 text-foreground-subtle">{title}</span>
        <span className="ml-auto truncate font-medium" title={label}>{label}</span>
        {adjustable && <kbd className="shrink-0 font-sans text-ui-sm text-foreground-subtle">Ctrl+T</kbd>}
      </div>
      {adjustable && (
        <input type="range" aria-label={title} min={index < 0 ? -1 : 0} max={options.length - 1} step={1}
          value={index} aria-valuetext={label}
          className="mt-1 block h-6 w-full cursor-pointer accent-[var(--color-brand)]"
          onMouseDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => { if (!e.ctrlKey && e.key !== "Escape") e.stopPropagation(); }}
          onChange={(e) => {
            const entry = options[e.currentTarget.valueAsNumber];
            if (entry) onChange(entry.value);
          }} />
      )}
    </div>
  );
}
