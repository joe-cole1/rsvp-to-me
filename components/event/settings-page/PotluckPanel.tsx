"use client";

import { useTranslations } from "next-intl";

import React, { useState } from "react";
import { Plus } from "lucide-react";
import type { ResolvedTheme } from "@/lib/theme";
import { addPotluckItem, removePotluckItem, unclaimPotluckItem } from "@/app/actions/event";
import type { EventInput, PotluckItemEntry, RunSave } from "./types";
import { Section } from "./ui";
import { Button } from "@/components/ui/Button";
import { useCaptcha } from "@/components/ui/CaptchaProvider";
import { Input } from "@/components/ui/Field";

const EMPTY_ITEM: { label: string; quantity: number | "" } = { label: "", quantity: 1 };

/**
 * The potluck list and the item being typed. The page calls this, not the panel: the
 * panel unmounts when the host opens another section, and these must not.
 */
export function usePotluckEditor(event: EventInput, runSave: RunSave) {
  const { runWithCaptcha } = useCaptcha();
  const [potluckItems, setPotluckItems] = useState<PotluckItemEntry[]>(event.potluckItems || []);
  const [newItem, setNewItem] = useState(EMPTY_ITEM);
  const editNewItem = (patch: Partial<typeof EMPTY_ITEM>) =>
    setNewItem((item) => ({ ...item, ...patch }));

  const handleAddPotluckItem = () => {
    const label = newItem.label.trim();
    const quantity = newItem.quantity === "" ? 1 : newItem.quantity;
    if (!label) return;

    runSave(async () => {
      const result = await runWithCaptcha("potluck_manage", (token) =>
        addPotluckItem(event.id, label, quantity, token)
      );
      if (!result?.id) return false;
      setPotluckItems((prev) => [
        ...prev,
        { id: result.id, eventId: event.id, label, quantity, claims: [], createdAt: new Date() },
      ]);
      setNewItem(EMPTY_ITEM);
      return true;
    });
  };

  const handleRemovePotluckItem = (itemId: string) =>
    runSave(async () => {
      await removePotluckItem(itemId);
      setPotluckItems((prev) => prev.filter((i) => i.id !== itemId));
      return true;
    });

  const handleUnclaimItem = (itemId: string, claimId: string) =>
    runSave(async () => {
      const result = await unclaimPotluckItem(itemId, claimId);
      if (!result.success) return false;
      setPotluckItems((prev) =>
        prev.map((i) =>
          i.id === itemId ? { ...i, claims: i.claims.filter((c) => c.id !== claimId) } : i
        )
      );
      return true;
    });

  return {
    potluckItems,
    newItem,
    editNewItem,
    handleAddPotluckItem,
    handleRemovePotluckItem,
    handleUnclaimItem,
  };
}

export function PotluckPanel({
  editor,
  isPending,
  t,
}: {
  editor: ReturnType<typeof usePotluckEditor>;
  isPending: boolean;
  t: ResolvedTheme;
}) {
  const { potluckItems, newItem, editNewItem } = editor;
  const translate = useTranslations("Ui.Event.PotluckPanel");

  const [addingPotluck, setAddingPotluck] = useState(false);

  return (
    <Section title={translate("managePotluckItems")} t={t}>
      {/* Add Potluck Item Form */}
      {addingPotluck ? (
        <div
          style={{
            padding: "16px",
            borderRadius: "12px",
            border: `1px solid ${t.inputBorder}`,
            marginBottom: "20px",
          }}
        >
          <div
            style={{
              fontWeight: 700,
              fontSize: "14px",
              color: t.textPrimary,
              marginBottom: "12px",
            }}
          >
            {translate("addNewItem")}
          </div>
          <div style={{ display: "flex", gap: "8px", marginBottom: "12px" }}>
            <Input
              theme={t}
              aria-label={translate("itemNameEGRedWine")}
              style={{ flex: 1, width: "auto" }}
              placeholder={translate("itemNameEGRedWine")}
              value={newItem.label}
              onChange={(e) => editNewItem({ label: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === "Enter") editor.handleAddPotluckItem();
              }}
            />
            <Input
              theme={t}
              aria-label={translate("qty")}
              type="number"
              min="1"
              style={{ width: "72px", textAlign: "center", padding: "10px 6px" }}
              value={newItem.quantity}
              onChange={(e) => {
                const num = parseInt(e.target.value);
                editNewItem({ quantity: isNaN(num) ? "" : Math.max(1, num) });
              }}
              placeholder={translate("qty")}
            />
          </div>
          <div style={{ display: "flex", gap: "8px" }}>
            <Button
              theme={t}
              variant="primary"
              type="button"
              onClick={() => {
                editor.handleAddPotluckItem();
                setAddingPotluck(false);
              }}
              disabled={!newItem.label.trim() || isPending}
              style={{ flex: 1 }}
            >
              {translate("addItem")}
            </Button>
            <Button
              theme={t}
              variant="secondary"
              type="button"
              onClick={() => {
                setAddingPotluck(false);
                editNewItem(EMPTY_ITEM);
              }}
              style={{ flex: 1 }}
            >
              {translate("cancel")}
            </Button>
          </div>
        </div>
      ) : (
        <Button
          theme={t}
          variant="add"
          fullWidth
          onClick={() => setAddingPotluck(true)}
          style={{ marginBottom: "20px" }}
        >
          <Plus size={14} aria-hidden="true" /> {translate("addItem")}
        </Button>
      )}

      {/* List Existing Potluck Items */}
      <div>
        <div
          style={{
            fontWeight: 700,
            fontSize: "14px",
            color: t.textPrimary,
            marginBottom: "12px",
          }}
        >
          {translate("itemsNeeded")}
          {potluckItems.length})
        </div>
        {potluckItems.length === 0 ? (
          <div style={{ fontSize: "13px", color: t.textSecondary }}>
            {translate("noPotluckItemsAddedYetUse")}
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
            {potluckItems.map((item) => {
              const totalClaimed = item.claims
                ? item.claims.reduce((sum, c) => sum + c.quantity, 0)
                : 0;
              const remaining = Math.max(0, item.quantity - totalClaimed);
              return (
                <div
                  key={item.id}
                  style={{
                    border: `1px solid ${t.inputBorder}`,
                    borderRadius: "12px",
                    padding: "12px 16px",
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: "8px",
                    }}
                  >
                    <div style={{ flex: 1 }}>
                      <span style={{ fontSize: "14px", fontWeight: 600, color: t.textPrimary }}>
                        {item.label}{" "}
                        {item.quantity > 1 && translate("neededQuantity", { count: item.quantity })}
                      </span>
                      {totalClaimed > 0 && (
                        <span
                          style={{ fontSize: "12px", color: t.textSecondary, marginLeft: "8px" }}
                        >
                          {translate("remainingQuantity", { count: remaining })}
                        </span>
                      )}
                    </div>
                    <Button
                      theme={t}
                      variant="destructive"
                      size="sm"
                      type="button"
                      onClick={() => editor.handleRemovePotluckItem(item.id)}
                    >
                      {translate("remove")}
                    </Button>
                  </div>
                  {item.claims && item.claims.length > 0 && (
                    <div
                      style={{
                        marginTop: "8px",
                        borderTop: `1px dashed ${t.cardBorder}`,
                        paddingTop: "6px",
                        display: "flex",
                        flexDirection: "column",
                        gap: "4px",
                      }}
                    >
                      {item.claims.map((claim) => (
                        <div
                          key={claim.id}
                          style={{
                            fontSize: "13px",
                            color: t.textSecondary,
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: "8px",
                          }}
                        >
                          <span>
                            • {claim.guestName}{" "}
                            <span style={{ color: t.textMuted }}>
                              {translate("bringingQuantity", { count: claim.quantity })}
                            </span>
                          </span>
                          <Button
                            theme={t}
                            variant="destructive"
                            size="sm"
                            type="button"
                            onClick={() => editor.handleUnclaimItem(item.id, claim.id)}
                            title={translate("removeClaim")}
                          >
                            {translate("unclaim")}
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </Section>
  );
}
