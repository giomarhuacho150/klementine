import type { ReactNode } from "react";

interface MarkdownViewProps {
    content: string;
    onOpenUrl?: (url: string) => void;
    className?: string;
}

const INLINE_TOKEN_RE =
    /(`([^`]+)`|\[((?:[^\]\\]|\\.)+)\]\((https?:\/\/[^\s)]+)\)|\*\*([^*]+(?:\*(?!\*)[^*]*)*)\*\*|\*([^\s*](?:[^*]*[^\s*])?)\*)/g;

function renderInline(text: string, onOpenUrl?: (url: string) => void, depth = 0, insideLink = false): ReactNode[] {
    if (depth > 4) {
        return [text];
    }

    const nodes: ReactNode[] = [];
    let lastIndex = 0;
    let match: RegExpExecArray | null;
    let keyIdx = 0;

    // Create a fresh RegExp instance per recursion level so nested calls don't clobber lastIndex
    const re = new RegExp(INLINE_TOKEN_RE.source, "g");
    while ((match = re.exec(text)) !== null) {
        if (match.index > lastIndex) {
            nodes.push(text.slice(lastIndex, match.index));
        }

        if (match[2] !== undefined) {
            nodes.push(
                <code
                    key={`code-${depth}-${keyIdx++}`}
                    className="font-mono-num rounded-[6px] bg-[var(--km-surface)] px-1.5 py-0.5 text-[12.5px] text-[var(--km-text-primary)]"
                >
                    {match[2]}
                </code>,
            );
        } else if (match[3] !== undefined && match[4] !== undefined) {
            const rawLabel = match[3].replace(/\\([[\]*_`])/g, "$1");
            const href = match[4];
            const renderedLabel = renderInline(rawLabel, onOpenUrl, depth + 1, true);
            if (insideLink) {
                nodes.push(...renderedLabel);
            } else {
                nodes.push(
                    <button
                        key={`link-${depth}-${keyIdx++}`}
                        type="button"
                        onClick={() => onOpenUrl?.(href)}
                        title={href}
                        className="inline cursor-pointer font-medium text-[var(--km-accent)] underline decoration-current/45 underline-offset-2 transition-opacity hover:opacity-85"
                    >
                        {renderedLabel}
                    </button>,
                );
            }
        } else if (match[5] !== undefined) {
            nodes.push(
                <strong
                    key={`bold-${depth}-${keyIdx++}`}
                    className={insideLink ? "font-semibold" : "font-semibold text-[var(--km-text-heading)]"}
                >
                    {renderInline(match[5], onOpenUrl, depth + 1, insideLink)}
                </strong>,
            );
        } else if (match[6] !== undefined) {
            nodes.push(
                <em
                    key={`em-${depth}-${keyIdx++}`}
                    className={insideLink ? "italic" : "italic text-[var(--km-text-primary)]"}
                >
                    {renderInline(match[6], onOpenUrl, depth + 1, insideLink)}
                </em>,
            );
        }

        lastIndex = match.index + match[0].length;
    }

    if (lastIndex < text.length) {
        nodes.push(text.slice(lastIndex));
    }

    return nodes;
}

export function MarkdownView({ content, onOpenUrl, className = "" }: MarkdownViewProps) {
    const lines = content.replace(/\r\n/g, "\n").split("\n");
    const blocks: ReactNode[] = [];
    let i = 0;

    while (i < lines.length) {
        const rawLine = lines[i];
        const trimmed = rawLine.trim();

        if (!trimmed) {
            i += 1;
            continue;
        }

        const codeFenceMatch = trimmed.match(/^```([\w-]*)\s*$/);
        if (codeFenceMatch) {
            const codeLines: string[] = [];
            const startKey = i;
            i += 1;
            while (i < lines.length && !/^```\s*$/.test(lines[i].trim())) {
                codeLines.push(lines[i]);
                i += 1;
            }
            if (i < lines.length) i += 1;
            blocks.push(
                <pre
                    key={`code-block-${startKey}`}
                    className="max-w-full overflow-x-auto rounded-[14px] border border-[var(--km-border)] bg-[var(--km-surface)] px-4 py-3"
                >
                    <code
                        data-language={codeFenceMatch[1] || undefined}
                        className="font-mono-num whitespace-pre text-[12.5px] leading-relaxed text-[var(--km-text-primary)]"
                    >
                        {codeLines.join("\n")}
                    </code>
                </pre>,
            );
            continue;
        }

        // Horizontal rule
        if (/^[-*_]{3,}$/.test(trimmed)) {
            blocks.push(<hr key={`hr-${i}`} style={{ borderColor: "var(--km-divider)" }} className="my-2 border-t" />);
            i += 1;
            continue;
        }

        // Headings (#, ##, ###)
        const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
        if (headingMatch) {
            const level = headingMatch[1].length;
            const headingText = headingMatch[2].trim();
            blocks.push(
                <h4
                    key={`h-${i}`}
                    className={`font-medium text-[var(--km-text-heading)] ${
                        level <= 2 ? "mt-2 text-[15px]" : "mt-1.5 text-[14px]"
                    }`}
                >
                    {renderInline(headingText, onOpenUrl)}
                </h4>,
            );
            i += 1;
            continue;
        }

        // Blockquotes (> ...)
        if (/^>\s?/.test(trimmed)) {
            const quoteLines: string[] = [];
            const startKey = i;
            while (i < lines.length) {
                const cur = lines[i].trim();
                if (!/^>\s?/.test(cur)) break;
                quoteLines.push(cur.replace(/^>\s?/, ""));
                i += 1;
            }
            blocks.push(
                <blockquote
                    key={`bq-${startKey}`}
                    style={{ borderLeftColor: "var(--km-accent)" }}
                    className="border-l-2 pl-3 text-[13.5px] leading-relaxed text-[var(--km-text-secondary)]"
                >
                    {renderInline(quoteLines.join(" "), onOpenUrl)}
                </blockquote>,
            );
            continue;
        }

        // Bullet lists (-, *, •)
        if (/^[-*•]\s+/.test(trimmed)) {
            const items: string[] = [];
            const startKey = i;
            while (i < lines.length) {
                const cur = lines[i].trim();
                const itemMatch = cur.match(/^[-*•]\s+(.+)$/);
                if (!itemMatch) break;
                items.push(itemMatch[1]);
                i += 1;
            }
            blocks.push(
                <ul key={`ul-${startKey}`} className="flex flex-col gap-1.5 pl-4">
                    {items.map((item, idx) => (
                        <li
                            key={idx}
                            className="list-disc text-[13.5px] leading-relaxed text-[var(--km-text-secondary)] marker:text-[var(--km-accent)]"
                        >
                            {renderInline(item, onOpenUrl)}
                        </li>
                    ))}
                </ul>,
            );
            continue;
        }

        // Ordered lists (1. ...)
        if (/^\d+\.\s+/.test(trimmed)) {
            const items: string[] = [];
            const startKey = i;
            while (i < lines.length) {
                const cur = lines[i].trim();
                const itemMatch = cur.match(/^\d+\.\s+(.+)$/);
                if (!itemMatch) break;
                items.push(itemMatch[1]);
                i += 1;
            }
            blocks.push(
                <ol key={`ol-${startKey}`} className="flex flex-col gap-1.5 pl-5">
                    {items.map((item, idx) => (
                        <li
                            key={idx}
                            className="list-decimal text-[13.5px] leading-relaxed text-[var(--km-text-secondary)]"
                        >
                            {renderInline(item, onOpenUrl)}
                        </li>
                    ))}
                </ol>,
            );
            continue;
        }

        // Regular paragraph
        const paraLines: string[] = [trimmed];
        const startKey = i;
        i += 1;
        while (i < lines.length) {
            const next = lines[i].trim();
            if (
                !next ||
                /^#{1,4}\s+/.test(next) ||
                /^>\s?/.test(next) ||
                /^[-*•]\s+/.test(next) ||
                /^\d+\.\s+/.test(next) ||
                /^[-*_]{3,}$/.test(next)
            ) {
                break;
            }
            paraLines.push(next);
            i += 1;
        }

        blocks.push(
            <p key={`p-${startKey}`} className="text-[13.5px] leading-relaxed text-[var(--km-text-secondary)]">
                {renderInline(paraLines.join(" "), onOpenUrl)}
            </p>,
        );
    }

    return <div className={`flex flex-col gap-2 ${className}`}>{blocks}</div>;
}
