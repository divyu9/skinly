import { Link } from "react-router-dom";
import { BoxesIcon, ChevronRightIcon, ScanLineIcon, TagsIcon } from "lucide-react";

/** Meesho's daily work, kept in sight: nothing from Meesho comes in by itself, so the dashboard has to remind. */
export function MeeshoBox() {
  return (
    <section aria-label="Meesho" className="sticker flex flex-col gap-3 rounded-2xl bg-sunny p-4 text-[#1c1917] md:flex-row md:items-center md:px-5">
      <Link to="/backend-skinly/meesho" className="group flex min-w-0 flex-1 items-center gap-3">
        <span className="grid size-12 shrink-0 place-items-center rounded-xl border-2 border-[#1c1917] bg-white"><ScanLineIcon className="size-6" /></span>
        <span className="min-w-0">
          <span className="flex items-center gap-1 text-xl font-extrabold">Meesho <ChevronRightIcon className="size-5 transition-transform group-hover:translate-x-0.5" /></span>
          <span className="block text-sm font-medium">Aaj ke label, return scan aur stock sheet</span>
        </span>
      </Link>
      <div className="grid grid-cols-3 gap-2 md:flex">
        {([["scan", "Scan return", ScanLineIcon], ["labels", "Labels", TagsIcon], ["returns", "Stock sheet", BoxesIcon]] as const).map(([tab, label, Icon]) => (
          <Link key={tab} to={`/backend-skinly/meesho?tab=${tab}`}
            className="flex min-h-11 items-center justify-center gap-1.5 rounded-lg border-2 border-[#1c1917] bg-white px-2 py-2 text-center text-sm font-bold hover:bg-white/80 md:px-3.5">
            <Icon className="hidden size-4 shrink-0 sm:block" /> {label}
          </Link>
        ))}
      </div>
    </section>
  );
}
