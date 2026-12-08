import { useState, type ReactNode, type UIEvent } from "react";

interface ScrollableViewProps {
  children: ReactNode;
  className?: string;
}

export function ScrollableView({
  children,
  className = "",
}: ScrollableViewProps) {
  const [scrolled, setScrolled] = useState(false);

  const handleScroll = (e: UIEvent<HTMLDivElement>) => {
    const isScrolled = e.currentTarget.scrollTop > 4;
    if (isScrolled !== scrolled) {
      setScrolled(isScrolled);
    }
  };

  return (
    <div
      onScroll={handleScroll}
      className={`matte-scroll h-full min-h-0 w-full overflow-x-hidden overflow-y-auto pr-1.5 ${
        scrolled ? "matte-scroll-fade" : ""
      }`}
    >
      <div className={`min-h-full w-full pb-5 ${className}`}>{children}</div>
    </div>
  );
}
