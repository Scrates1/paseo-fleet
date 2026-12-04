import { defineTranslations, useTranslation } from "@getpaseo/plugin/client";
import { en, resolveUpstreamLocale, zhCN, type TranslateFn } from "./i18n-resources.ts";

export const messages = defineTranslations({
  resources: {
    en,
    "zh-CN": zhCN,
  },
});

export function useFleetTranslation() {
  const { t, locale } = useTranslation(messages);
  const upstreamLocale = resolveUpstreamLocale(locale);
  return {
    t: t as unknown as TranslateFn,
    locale,
    isZh: upstreamLocale === "zh-CN",
    upstreamLocale,
  };
}

export {
  createStaticTranslator,
  localizeServerMessage,
  resolvePublishErrorMessage,
  resolveReadOnlyMessage,
  resolveUpstreamLocale,
  resolveUpstreamWarningMessage,
  type TranslateFn,
  type UpstreamLocale,
} from "./i18n-resources.ts";
