import { useRef, useState, type RefObject } from "react";
import { Copy, Ellipsis, FolderOpen, GitCommitVertical, RefreshCw, Search, X } from "lucide-react";
import { Button, buttonVariants } from "../components/ui/button.js";
import { MenuItem, MenuPopover } from "../components/ui/menu-popover.js";
import { t } from "../i18n/messages.js";
import { cn } from "../lib/cn.js";

export function WorkspaceFileTreeToolbar({
  rootPath,
  title,
  inputRef,
  searchQuery,
  onSearch,
  onEnterResults,
  hasChanges,
  showChangedOnly,
  onToggleFilter,
  refreshing,
  onRefresh,
}: {
  rootPath: string;
  title: string;
  inputRef: RefObject<HTMLInputElement | null>;
  searchQuery: string;
  onSearch(query: string): void;
  onEnterResults(): void;
  hasChanges: boolean;
  showChangedOnly: boolean;
  onToggleFilter(): void;
  refreshing: boolean;
  onRefresh(): void;
}) {
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const filterLabel = t(showChangedOnly ? "workspaceFileTree.showAllFiles" : "workspaceFileTree.showChangedFiles");
  function closeMenu() {
    setMenuOpen(false);
    menuButtonRef.current?.focus({ preventScroll: true });
  }

  return (
    <div className="flex min-w-0 shrink-0 flex-col gap-1 px-2 pt-2">
      <div className="relative flex min-w-0 items-center">
        <Search
          className="pointer-events-none absolute left-2 size-3.5 text-[var(--color-foreground-subtle)]"
          strokeWidth={1.8}
          aria-hidden="true"
        />
        <input
          ref={inputRef}
          type="text"
          value={searchQuery}
          aria-label={t("workspaceFileTree.searchLabel")}
          placeholder={t("workspaceFileTree.searchPlaceholder")}
          onChange={(event) => onSearch(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
            if (event.key === "Escape" && searchQuery) {
              event.preventDefault();
              event.stopPropagation();
              onSearch("");
            } else if (event.key === "ArrowDown" || (event.key === "Enter" && searchQuery.trim())) {
              event.preventDefault();
              onEnterResults();
            }
          }}
          className="h-8 w-full min-w-0 rounded-lg border border-input-border bg-input px-7 text-ui-base text-foreground outline-none transition-[border-color,box-shadow] duration-150 placeholder:text-foreground-subtlest hover:border-input-border-hover focus:border-input-border-focused focus:ring-2 focus:ring-ring/15"
        />
        {searchQuery && (
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={t("workspaceFileTree.clearSearch")}
            title={t("workspaceFileTree.clearSearch")}
            onClick={() => {
              onSearch("");
              inputRef.current?.focus();
            }}
            className="absolute right-1 rounded-md"
          >
            <X className="size-3.5" />
          </Button>
        )}
      </div>
      <div className="flex min-w-0 items-center gap-1">
        <h3 title={rootPath} className="min-w-0 flex-1 truncate pl-1 text-ui-caption font-medium text-[var(--color-foreground-subtle)]">
          {title}
        </h3>
        <button
          ref={menuButtonRef}
          type="button"
          title={t("common.more")}
          aria-label={t("common.more")}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((open) => !open)}
          className={cn(buttonVariants({ variant: "ghost", size: "icon-sm" }), "shrink-0 aria-expanded:bg-selected aria-expanded:text-selected-foreground")}
        >
          <Ellipsis className="size-4" strokeWidth={1.8} />
        </button>
        {(hasChanges || showChangedOnly) && (
          <Button
            variant="ghost"
            size="icon-sm"
            title={filterLabel}
            aria-label={filterLabel}
            aria-pressed={showChangedOnly}
            className={cn("relative shrink-0", showChangedOnly && "bg-selected text-selected-foreground")}
            onClick={onToggleFilter}
          >
            <GitCommitVertical className="size-4" strokeWidth={1.8} />
            {showChangedOnly && <span className="absolute right-1 bottom-1 size-1 rounded-full bg-current" />}
          </Button>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          className="shrink-0"
          title={t("vela.fileTree.refresh")}
          aria-label={t("vela.fileTree.refresh")}
          disabled={refreshing}
          onClick={onRefresh}
        >
          <RefreshCw className={cn("size-3.5", refreshing && "animate-spin")} strokeWidth={1.8} />
        </Button>
      </div>
      <MenuPopover open={menuOpen} onClose={closeMenu} anchorRef={menuButtonRef} side="bottom" align="end" className="w-48">
        <div
          className="flex flex-col gap-0.5"
          ref={(menu) => {
            if (menu && menuOpen && !menu.contains(document.activeElement)) {
              menu.querySelector("button")?.focus({ preventScroll: true });
            }
          }}
        >
          <MenuItem icon={<FolderOpen />} onSelect={() => {
            closeMenu();
            void window.vela?.showItemInFolder(rootPath);
          }}>
            {t("fileManager.openInFileManager")}
          </MenuItem>
          <MenuItem icon={<Copy />} onSelect={() => {
            closeMenu();
            void navigator.clipboard.writeText(rootPath);
          }}>
            {t("fileManager.copyPath")}
          </MenuItem>
        </div>
      </MenuPopover>
    </div>
  );
}
