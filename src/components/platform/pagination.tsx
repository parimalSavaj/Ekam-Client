import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * Previous and Next for a list split into pages. Pages are links, so the address holds the page and
 * the browser's back button works. Renders nothing when everything fits on one page.
 */
export function Pagination({
  label,
  page,
  pageCount,
  hrefFor,
}: {
  /** Names the list for screen readers, for example "Knowledge base pages". */
  label: string;
  /** Starts at 1. */
  page: number;
  pageCount: number;
  hrefFor: (page: number) => string;
}) {
  if (pageCount <= 1) return null;

  // Phones show only the arrows, because the words do not fit beside the sidebar. Screen readers still get them.
  const previous = <><ChevronLeft aria-hidden="true" /><span className="max-sm:sr-only">Previous</span></>;
  const next = <><span className="max-sm:sr-only">Next</span><ChevronRight aria-hidden="true" /></>;

  return (
    <nav aria-label={label} className="mt-6 flex items-center justify-between gap-3">
      {page > 1
        ? <Button variant="outline" asChild><Link href={hrefFor(page - 1)} scroll={false}>{previous}</Link></Button>
        : <Button variant="outline" disabled>{previous}</Button>}
      <p className="text-center text-sm text-muted-foreground">Page {page} of {pageCount}</p>
      {page < pageCount
        ? <Button variant="outline" asChild><Link href={hrefFor(page + 1)} scroll={false}>{next}</Link></Button>
        : <Button variant="outline" disabled>{next}</Button>}
    </nav>
  );
}
