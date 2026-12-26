import { SettingsSectionPage } from "@/components/settings/settings-shell";
import { Disclosure } from "@/components/ui/disclosure";
import { HELP_GUIDES, type HelpBlock } from "@/lib/help-content";
import { requirePrincipal } from "@/lib/server/session";

function Block({ block }: { block: HelpBlock }) {
  if (block.kind === "paragraph") return <p>{block.text}</p>;
  return (
    <ul className="list-disc space-y-1 pl-5">
      {block.items.map((item) => (
        <li key={item}>{item}</li>
      ))}
    </ul>
  );
}

/**
 * Settings › Help (M12c): one collapsed guide per topic, static content from
 * `lib/help-content.ts`. Every signed-in user sees the same guides; nothing is read from the
 * database except the session.
 */
export default async function HelpSettingsPage() {
  const principal = await requirePrincipal();
  return (
    <SettingsSectionPage current="help" role={principal.role}>
      <div className="space-y-3" data-testid="help-guides">
        {HELP_GUIDES.map((guide) => (
          <Disclosure
            key={guide.id}
            heading={guide.title}
            testId={`help-${guide.id}`}
            className="bg-surface/80"
          >
            <div className="max-w-prose space-y-2 text-sm leading-6 text-muted">
              {guide.blocks.map((block, index) => (
                <Block key={index} block={block} />
              ))}
            </div>
          </Disclosure>
        ))}
      </div>
    </SettingsSectionPage>
  );
}
