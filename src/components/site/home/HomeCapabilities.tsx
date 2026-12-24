import Link from "next/link";
import {
  CAPABILITY_PHASES,
  capabilitiesForPhase,
  type CapabilityPhase,
} from "@/lib/site/capabilities";

type Styles = Record<string, string>;

export function HomeCapabilities({ s }: { s: Styles }) {
  return (
    <div className={s.capGrid}>
      {CAPABILITY_PHASES.map((phase, col) => (
        <CapabilityColumn key={phase.id} phase={phase.id} title={phase.title} s={s} first={col === 0} />
      ))}
    </div>
  );
}

function CapabilityColumn({
  phase,
  title,
  s,
  first,
}: {
  phase: CapabilityPhase;
  title: string;
  s: Styles;
  first: boolean;
}) {
  const items = capabilitiesForPhase(phase);
  return (
    <div className={`${s.capCol} ${first ? s.capColFirst : ""}`}>
      <h3 className={s.capPhase}>{title}</h3>
      <ul className={s.capList}>
        {items.map((item) => (
          <li key={`${phase}-${item.name}`} className={s.capItem}>
            <Link href={item.href} className={s.capLink}>
              <span className={s.capName}>{item.name}</span>
              <span className={s.capSentence}>{item.sentence}</span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}