"use client";
import { useTranslations } from "next-intl";

import { X } from "lucide-react";
import { APP_SHELL, APP_SHELL_THEME } from "@/lib/theme";
import { Button } from "@/components/ui/Button";
import { AdminNavItems } from "./AdminNavItems";
import type { SetAdminFeedback, TabId } from "./types";

export function AdminMobileDrawer({
  isDrawerOpen,
  setIsDrawerOpen,
  activeTab,
  handleTabChange,
  setFeedback,
}: {
  isDrawerOpen: boolean;
  setIsDrawerOpen: React.Dispatch<React.SetStateAction<boolean>>;
  activeTab: TabId;
  handleTabChange: (id: TabId) => void;
  setFeedback: SetAdminFeedback;
}) {
  const tr = useTranslations("Ui.Admin");
  const common = useTranslations("Ui.Common");

  return (
    <>
      {isDrawerOpen && (
        <div
          style={{
            position: "fixed",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            backgroundColor: APP_SHELL.chromeBackdrop,
            backdropFilter: "blur(4px)",
            zIndex: 999,
            display: "flex",
            justifyContent: "flex-start",
          }}
          onClick={() => setIsDrawerOpen(false)}
        >
          <div
            style={{
              width: "280px",
              height: "100%",
              backgroundColor: APP_SHELL.chromeSurface,
              borderInlineEnd: `1px solid ${APP_SHELL.navBorder}`,
              padding: "24px 20px",
              boxSizing: "border-box",
              display: "flex",
              flexDirection: "column",
              gap: "20px",
              position: "relative",
              animation: "slideIn 0.25s cubic-bezier(0.16, 1, 0.3, 1)",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <h3 style={{ fontSize: "16px", fontWeight: 800, color: APP_SHELL_THEME.textPrimary }}>
                {tr("adminNavigation")}
              </h3>
              <Button
                theme={APP_SHELL_THEME}
                variant="icon"
                type="button"
                aria-label={common("close")}
                onClick={() => setIsDrawerOpen(false)}
              >
                <X size={20} aria-hidden="true" />
              </Button>
            </div>

            <div style={{ height: "1px", backgroundColor: APP_SHELL.navBorder }} />

            {/* The 4px padding (and matching negative margin) keeps the items' fills and
                focus rings clear of the scroll container's edge. */}
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                gap: "4px",
                overflowY: "auto",
                flex: 1,
                padding: "4px",
                margin: "-4px",
              }}
            >
              <AdminNavItems
                activeTab={activeTab}
                onSelect={(id) => {
                  handleTabChange(id);
                  setFeedback(null);
                  setIsDrawerOpen(false);
                }}
              />
            </div>
          </div>
        </div>
      )}
    </>
  );
}
