import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowRight,
  BookOpenCheck,
  ChartColumn,
  Download,
  FileJson,
  Moon,
  MoreHorizontal,
  Pause,
  Play,
  RotateCcw,
  Search,
  Square,
  Sun,
  Upload,
} from "lucide-react";
import traceciteLogo from "../assets/tracecite-logo.png";

interface CommandHeaderProps {
  isPlaying: boolean;
  validation: boolean;
  canExport: boolean;
  hasReport: boolean;
  hasEvaluation: boolean;
  theme: "dark" | "light";
  onToggleTheme: () => void;
  onExportCsv: () => void;
  onExportJson: () => void;
  onImportJson: (file: File) => void;
  hasSearched: boolean;
  searchInput: string;
  onSearchInputChange: (value: string) => void;
  onSearchSubmit: (e: React.FormEvent) => void;
  onBackToHero: () => void;
  onStopRun: () => void;
  paused: boolean;
  pauseDisabled: boolean;
  onTogglePause: () => void;
}

export function CommandHeader({
  isPlaying,
  validation,
  canExport,
  hasReport,
  hasEvaluation,
  theme,
  onToggleTheme,
  onExportCsv,
  onExportJson,
  onImportJson,
  hasSearched,
  searchInput,
  onSearchInputChange,
  onSearchSubmit,
  onBackToHero,
  onStopRun,
  paused,
  pauseDisabled,
  onTogglePause,
}: CommandHeaderProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onPointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    return () => window.removeEventListener("mousedown", onPointerDown);
  }, []);

  return (
    <header
      className="sticky top-0 z-40 h-14 border-b backdrop-blur-md"
      style={{
        backgroundColor: "color-mix(in srgb, var(--bg-canvas) 86%, transparent)",
        borderColor: hasSearched ? "var(--border-subtle)" : "transparent",
      }}
    >
      <div className="mx-auto grid h-full max-w-[1160px] grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 px-4 sm:grid-cols-[1fr_auto_1fr] sm:gap-4 sm:px-6">
        <div className="flex items-center justify-start">
          <button
            type="button"
            onClick={onBackToHero}
            className="inline-flex cursor-pointer items-center gap-2.5 whitespace-nowrap transition-transform duration-150 ease-out active:scale-[0.96]"
            title="返回 TraceCite 首页"
          >
            <img
              src={traceciteLogo}
              alt="TraceCite Logo"
              className="h-8 w-8 shrink-0 object-contain"
            />
            {hasSearched && (
              <span
                data-flight="brand"
                className="font-display hidden text-base font-semibold tracking-tight md:inline"
                style={{ color: "var(--text-primary)" }}
              >
                TraceCite
              </span>
            )}
          </button>
        </div>

        <div className="flex min-w-0 items-center justify-center">
          {validation ? (
            <button type="button" onClick={onBackToHero}
              className="inline-flex items-center gap-1.5 rounded-full px-3 py-2 text-xs font-medium dela-btn">
              <RotateCcw className="h-3.5 w-3.5" aria-hidden />返回调研首页
            </button>
          ) : hasSearched && (
            <form
              data-flight="search"
              onSubmit={onSearchSubmit}
              className="flex w-full min-w-0 items-center gap-2 border px-3.5 py-1.5 transition-shadow duration-150 focus-within:shadow-md sm:w-[min(460px,54vw)]"
              style={{
                backgroundColor: "var(--bg-surface)",
                borderColor: "var(--border-strong)",
                boxShadow: "0 2px 10px rgba(15, 23, 42, 0.05)",
                borderRadius: 9999,
              }}
            >
              <Search
                className="h-3.5 w-3.5 shrink-0"
                strokeWidth={1.75}
                style={{ color: isPlaying ? "var(--status-active)" : "var(--text-muted)" }}
              />
              <input
                type="text"
                value={searchInput}
                readOnly={isPlaying}
                onChange={(e) => onSearchInputChange(e.target.value)}
                placeholder="输入学者姓名与机构，按回车核查"
                className="search-pill-input min-w-0 flex-1 bg-transparent text-xs"
                style={{ color: "var(--text-primary)" }}
              />
              {isPlaying ? (<>
                <button type="button" onClick={onTogglePause} disabled={pauseDisabled}
                  aria-label={paused ? "继续调研" : "暂停调研"} title={paused ? "继续调研" : "暂停调研"}
                  className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full disabled:opacity-40"
                  style={{backgroundColor:"var(--highlight-bg)", color:"var(--status-active)"}}>
                  {paused ? <Play size={14} className="fill-current" /> : <Pause size={14} className="fill-current" />}
                </button>
                <button
                  type="button"
                  onClick={onStopRun}
                  className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-white transition-transform duration-150 ease-out active:scale-[0.96]"
                  style={{ backgroundColor: "#ef4444" }}
                  title="中断当前调研"
                  aria-label="中断当前调研"
                >
                  <Square className="h-2.5 w-2.5 fill-current" />
                </button>
              </>
              ) : (
                <button
                  type="submit"
                  className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full transition-transform duration-150 ease-out active:scale-[0.96]"
                  style={{ backgroundColor: "var(--text-primary)", color: "var(--bg-surface)" }}
                  title="回车启动调研"
                >
                  <ArrowRight className="h-3 w-3" strokeWidth={2} />
                </button>
              )}
            </form>
          )}
        </div>

        <div ref={menuRef} className="relative flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onToggleTheme}
            aria-label="切换深浅主题"
            title={theme === "dark" ? "切换浅色模式" : "切换深色模式"}
            className="inline-flex h-8 w-8 items-center justify-center rounded-full dela-btn transition-transform duration-150 ease-out active:scale-[0.96]"
            style={{
              backgroundColor: "var(--bg-surface)",
              color: "var(--text-secondary)",
            }}
          >
            {theme === "dark" ? (
              <Sun className="h-4 w-4" strokeWidth={1.75} />
            ) : (
              <Moon className="h-4 w-4" strokeWidth={1.75} />
            )}
          </button>

          <button
            type="button"
            onClick={() => setMenuOpen((v) => !v)}
            aria-label="打开文件导入导出菜单"
            aria-expanded={menuOpen}
            className="inline-flex h-8 w-8 items-center justify-center rounded-full dela-btn transition-transform duration-150 ease-out active:scale-[0.96]"
            style={{
              backgroundColor: menuOpen ? "var(--highlight-bg)" : "var(--bg-surface)",
              color: menuOpen ? "var(--status-active)" : "var(--text-secondary)",
            }}
          >
            <MoreHorizontal className="h-4 w-4" strokeWidth={1.75} />
          </button>

          <AnimatePresence>
            {menuOpen && (
              <motion.div
                initial={{ opacity: 0, scale: 0.96, y: -4 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.96, y: -4, transition: { duration: 0.15, ease: "easeOut" } }}
                transition={{ duration: 0.2, ease: [0.2, 0, 0, 1] }}
                className="overscroll-contain absolute right-0 top-11 z-50 max-h-[75dvh] w-56 origin-top-right overflow-y-auto rounded-2xl border p-1.5"
                style={{
                  backgroundColor: "var(--bg-surface)",
                  borderColor: "var(--border-subtle)",
                  boxShadow: "var(--shadow-card)",
                }}
              >
                <div className="flex flex-col gap-0.5">
                  <label
                    className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-xs hover:opacity-80"
                    style={{ color: "var(--text-primary)" }}
                  >
                    <Upload className="h-3.5 w-3.5" strokeWidth={1.75} />
                    <span>导入调研结果 JSON</span>
                    <input
                      type="file"
                      accept=".json"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) {
                          onImportJson(file);
                          setMenuOpen(false);
                        }
                      }}
                    />
                  </label>
                  {hasReport && <a href="#section-report" onClick={() => setMenuOpen(false)}
                    className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs hover:opacity-80">
                    <BookOpenCheck aria-hidden className="h-3.5 w-3.5" strokeWidth={1.75}/>
                    查看报告与下载选项
                  </a>}
                  {hasEvaluation && <a href="#section-evaluation" onClick={() => setMenuOpen(false)}
                    className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs hover:opacity-80">
                    <ChartColumn aria-hidden className="h-3.5 w-3.5" strokeWidth={1.75}/>
                    查看评测与独立复核
                  </a>}
                  <button
                    type="button"
                    disabled={!canExport}
                    title={canExport ? undefined : "完成调研或导入结果后可以导出"}
                    onClick={() => {
                      onExportCsv();
                      setMenuOpen(false);
                    }}
                    className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs hover:opacity-80 disabled:opacity-40"
                    style={{ color: "var(--text-primary)" }}
                  >
                    <Download className="h-3.5 w-3.5" strokeWidth={1.75} />
                    <span>导出{validation ? "验证集" : ""}证据表 CSV</span>
                  </button>
                  <button
                    type="button"
                    disabled={!canExport}
                    title={canExport ? undefined : "完成调研或导入结果后可以导出"}
                    onClick={() => {
                      onExportJson();
                      setMenuOpen(false);
                    }}
                    className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs hover:opacity-80 disabled:opacity-40"
                    style={{ color: "var(--text-primary)" }}
                  >
                    <FileJson className="h-3.5 w-3.5" strokeWidth={1.75} />
                    <span>导出{validation ? "验证集" : "完整"}审计 JSON</span>
                  </button>
                  {hasSearched && (
                    <>
                      <div className="my-1 h-px" style={{ backgroundColor: "var(--border-subtle)" }} />
                      <button
                        type="button"
                        onClick={() => {
                          onBackToHero();
                          setMenuOpen(false);
                        }}
                        className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs hover:opacity-80"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.75} />
                        <span>返回首页搜索</span>
                      </button>
                    </>
                  )}
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>
    </header>
  );
}
