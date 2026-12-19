export {
  registry,
  providerFields,
  providerNames,
  providers,
  isCustom,
  allowedProviders,
  type ProviderKey,
} from "./provider-registry.cjs";
export const WHATSAPP_TEMPLATE_LANGUAGES = ["en_US", "de_DE", "es_ES", "nl_NL"] as const;
export type WhatsAppTemplateLanguage = (typeof WHATSAPP_TEMPLATE_LANGUAGES)[number];
