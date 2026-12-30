import React from "react";
import {
  Modal,
  SettingsAction,
  SettingsCard,
  SettingsRow,
} from "@getpaseo/plugin/client/ui";
import type { AnchorPromptState } from "./fleet-model.ts";
import type { TranslateFn } from "./i18n.ts";

export function AnchorPromptModal({
  t,
  anchorPrompt,
  busy,
  onConfirm,
  onCancel,
}: {
  t: TranslateFn;
  anchorPrompt: AnchorPromptState | null;
  busy: boolean;
  onConfirm: (target: AnchorPromptState) => void;
  onCancel: () => void;
}) {
  return (
    <Modal
      title={t("devices.anchorModalTitle")}
      open={Boolean(anchorPrompt)}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <Modal.Content>
        {anchorPrompt && (
          <SettingsCard>
            <SettingsRow
              label={t("devices.anchorModalHeading", { host: anchorPrompt.hostLabel })}
              hint={t("devices.anchorModalHint")}
            />
            <SettingsAction
              label={t("devices.anchorModalConfirmRow", { host: anchorPrompt.hostLabel })}
              actionLabel={t("devices.anchorModalConfirmAction")}
              disabled={busy}
              onPress={() => onConfirm(anchorPrompt)}
            />
            <SettingsAction
              label={t("devices.anchorModalCancelRow")}
              actionLabel={t("common.cancel")}
              onPress={onCancel}
            />
          </SettingsCard>
        )}
      </Modal.Content>
    </Modal>
  );
}
