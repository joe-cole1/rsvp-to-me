"use client";
import { AdminNavItems } from "./AdminNavItems";
import type { SetAdminFeedback, TabId } from "./types";

export function AdminSidebar({
  activeTab,
  handleTabChange,
  setFeedback,
}: {
  activeTab: TabId;
  handleTabChange: (id: TabId) => void;
  setFeedback: SetAdminFeedback;
}) {
  return (
    <div className="hidden lg:flex lg:flex-col lg:w-[240px] shrink-0 lg:border-b-0 mb-4 lg:mb-0">
      <AdminNavItems
        activeTab={activeTab}
        onSelect={(id) => {
          handleTabChange(id);
          setFeedback(null);
        }}
        itemStyle={{ whiteSpace: "nowrap" }}
      />
    </div>
  );
}
