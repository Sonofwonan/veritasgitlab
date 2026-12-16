import { z } from "zod";
import {
  DEFAULT_CLIENT_EXTRA_VERIFICATION,
  type ClientExtraVerificationConfig,
} from "./security";
import {
  DEFAULT_EARLY_RELEASE_POLICY,
  earlyReleasePolicySchema,
} from "./fixed-terms";

export { DEFAULT_CLIENT_EXTRA_VERIFICATION, type ClientExtraVerificationConfig };

export const CARD_KINDS = ["physical", "virtual", "one_time", "business_platinum"] as const;
export const cardKindSchema = z.enum(CARD_KINDS);
export type CardKind = z.infer<typeof cardKindSchema>;

export const cardStatusSchema = z.enum(["active", "locked", "frozen", "cancelled"]);
export type CardStatus = z.infer<typeof cardStatusSchema>;

export const cardNetworkSchema = z.enum(["Visa", "Mastercard"]);
export type CardNetwork = z.infer<typeof cardNetworkSchema>;

export const liveValuationOverrideSchema = z.enum(["inherit", "live", "fixed"]);
export type LiveValuationOverride = z.infer<typeof liveValuationOverrideSchema>;

export const clientFeatureFlagsSchema = z.object({
  // Navigation & Visibility
  canViewAccounts: z.boolean().default(true),
  canOpenAccounts: z.boolean().default(true),
  canViewTransactions: z.boolean().default(true),
  canViewInvestments: z.boolean().default(true),
  canViewFixedTerms: z.boolean().default(true),
  canSubscribeFixedTerms: z.boolean().default(true),
  canRequestEarlyFixedTermExit: z.boolean().default(true),
  canRedeemMaturedFixedTerms: z.boolean().default(true),
  canViewMarketWatch: z.boolean().default(true),
  canAccessCards: z.boolean().default(true),
  canViewKycTab: z.boolean().default(true),
  canViewSupportTab: z.boolean().default(true),
  canViewInboxTab: z.boolean().default(true),
  canUseLiveChat: z.boolean().default(true),
  canUseAiAssistant: z.boolean().default(true),
  canCloseOwnAccounts: z.boolean().default(true),
  canViewPortfolioPerformance: z.boolean().default(true),
  canViewFeeStatements: z.boolean().default(true),
  showQuickMoveFunds: z.boolean().default(true),
  showAdvisorContactCard: z.boolean().default(true),
  forceHideBalances: z.boolean().default(false),
  lockClientThemeAndFont: z.boolean().default(false),
  liveValuationMode: liveValuationOverrideSchema.default("inherit"),

  // Transfers, Wires, Beneficiaries & Trading
  canTransferInternal: z.boolean().default(true),
  requireApprovalForInternalTransfers: z.boolean().default(false),
  canWireExternal: z.boolean().default(true),
  canWireDomestic: z.boolean().default(true),
  canWireInternational: z.boolean().default(true),
  requireWireReference: z.boolean().default(false),
  canAddBeneficiaries: z.boolean().default(true),
  canDeleteBeneficiaries: z.boolean().default(true),
  autoApproveBeneficiaries: z.boolean().default(false),
  autoApproveWires: z.boolean().default(false),
  autoApproveAccountRequests: z.boolean().default(false),
  canInstitutionalTransfer: z.boolean().default(true),
  canTradeInvestments: z.boolean().default(false),
  canBuyInvestments: z.boolean().default(true),
  canSellInvestments: z.boolean().default(true),
  dailyWireLimit: z.number().finite().positive().nullable().default(null),
  maxSingleWireAmount: z.number().finite().positive().nullable().default(null),
  dailyInternalTransferLimit: z.number().finite().positive().nullable().default(null),
  maxSavedBeneficiaries: z.number().int().positive().nullable().default(null),
  maxTradeAmount: z.number().finite().positive().nullable().default(null),

  // Cards & Statements
  canRequestNewCards: z.boolean().default(true),
  canManageOwnCards: z.boolean().default(true),
  canLockOwnCardsOnly: z.boolean().default(false),
  maxCardDailyLimit: z.number().finite().positive().nullable().default(null),
  allowedCardKinds: z
    .array(cardKindSchema)
    .default(["virtual", "one_time", "business_platinum"]),
  canRevealCardDetails: z.boolean().default(true),
  canExportStatements: z.boolean().default(true),
  canViewDocumentVault: z.boolean().default(true),
  canScheduleRecurringTransfers: z.boolean().default(true),
  canPlaceLimitOrders: z.boolean().default(true),
  canDisputeTransactions: z.boolean().default(true),

  // Profile, Security & Access
  canEditContactDetails: z.boolean().default(true),
  canEditPreferences: z.boolean().default(true),
  canEditKyc: z.boolean().default(true),
  canUploadKycDocuments: z.boolean().default(true),
  canViewSecurityActivity: z.boolean().default(true),
  canChangePassword: z.boolean().default(true),
  canDisable2fa: z.boolean().default(true),
  canManageSessions: z.boolean().default(true),
  lockSecurityPreferences: z.boolean().default(false),
  forcePasswordChange: z.boolean().default(false),
  require2faEnrollment: z.boolean().default(false),
  bypassMaintenance: z.boolean().default(false),
});

export type ClientFeatureFlags = z.infer<typeof clientFeatureFlagsSchema>;

export const DEFAULT_CLIENT_FEATURE_FLAGS: ClientFeatureFlags = {
  canViewAccounts: true,
  canOpenAccounts: true,
  canCloseOwnAccounts: true,
  canViewTransactions: true,
  canViewInvestments: true,
  canViewFixedTerms: true,
  canSubscribeFixedTerms: true,
  canRequestEarlyFixedTermExit: true,
  canRedeemMaturedFixedTerms: true,
  canViewMarketWatch: true,
  canViewPortfolioPerformance: true,
  canAccessCards: true,
  canViewKycTab: true,
  canViewSupportTab: true,
  canViewInboxTab: true,
  canUseLiveChat: true,
  canUseAiAssistant: true,
  canViewFeeStatements: true,
  showQuickMoveFunds: true,
  showAdvisorContactCard: true,
  forceHideBalances: false,
  lockClientThemeAndFont: false,
  liveValuationMode: "inherit",
  canTransferInternal: true,
  requireApprovalForInternalTransfers: false,
  canWireExternal: true,
  canWireDomestic: true,
  canWireInternational: true,
  requireWireReference: false,
  canAddBeneficiaries: true,
  canDeleteBeneficiaries: true,
  autoApproveBeneficiaries: false,
  autoApproveWires: false,
  autoApproveAccountRequests: false,
  canInstitutionalTransfer: true,
  canTradeInvestments: false,
  canBuyInvestments: true,
  canSellInvestments: true,
  dailyWireLimit: null,
  maxSingleWireAmount: null,
  dailyInternalTransferLimit: null,
  maxSavedBeneficiaries: null,
  maxTradeAmount: null,
  canRequestNewCards: true,
  canManageOwnCards: true,
  canLockOwnCardsOnly: false,
  maxCardDailyLimit: null,
  allowedCardKinds: ["virtual", "one_time", "business_platinum"],
  canRevealCardDetails: true,
  canExportStatements: true,
  canViewDocumentVault: true,
  canScheduleRecurringTransfers: true,
  canPlaceLimitOrders: true,
  canDisputeTransactions: true,
  canEditContactDetails: true,
  canEditPreferences: true,
  canEditKyc: true,
  canUploadKycDocuments: true,
  canViewSecurityActivity: true,
  canChangePassword: true,
  canDisable2fa: true,
  canManageSessions: true,
  lockSecurityPreferences: false,
  forcePasswordChange: false,
  require2faEnrollment: false,
  bypassMaintenance: false,
};

export const noticeSeveritySchema = z.enum(["info", "warning", "critical"]);
export type NoticeSeverity = z.infer<typeof noticeSeveritySchema>;

export const clientNoticeSchema = z.object({
  enabled: z.boolean().default(false),
  title: z.string().trim().max(160).default(""),
  message: z.string().trim().max(1000).default(""),
  severity: noticeSeveritySchema.default("info"),
  requireAcknowledge: z.boolean().default(false),
  acknowledgedAt: z.string().nullable().default(null),
});

export type ClientNotice = z.infer<typeof clientNoticeSchema>;

export const DEFAULT_CLIENT_NOTICE: ClientNotice = {
  enabled: false,
  title: "",
  message: "",
  severity: "info",
  requireAcknowledge: false,
  acknowledgedAt: null,
};

export const clientControlsUpdateSchema = z
  .object({
    features: clientFeatureFlagsSchema.partial().optional(),
    notice: clientNoticeSchema.partial().optional(),
  })
  .strict();

export const accountControlsSchema = z.object({
  isHiddenFromClient: z.boolean().default(false),
  isFrozen: z.boolean().default(false),
  blockOutgoingTransfers: z.boolean().default(false),
  blockTrading: z.boolean().default(false),
  statusNote: z.string().trim().max(400).nullable().default(null),
});

export type AccountControls = z.infer<typeof accountControlsSchema>;

export const SITE_THEMES = ["swiss-navy", "classical", "obsidian-champagne", "emerald"] as const;
export type SiteThemeId = (typeof SITE_THEMES)[number];
export const siteThemeSchema = z.enum(SITE_THEMES);

export const CLIENT_FONT_SIZES = ["compact", "standard", "comfortable", "large"] as const;
export type ClientFontSize = (typeof CLIENT_FONT_SIZES)[number];
export const clientFontSizeSchema = z.enum(CLIENT_FONT_SIZES);

export const TOTP_TOLERANCE_SECONDS_OPTIONS = [30, 60, 90, 120, 180, 300] as const;

export const platformSettingsSchema = z.object({
  portalName: z.string().trim().min(2).max(120).default("Veritas Wealth"),
  portalTagline: z.string().trim().min(1).max(120).default("Private Banking"),
  advisorName: z.string().trim().min(2).max(120).default("Private Advisor"),
  advisorEmail: z.string().trim().email().max(254).default("veritaswealth@accountant.com"),
  siteTheme: siteThemeSchema.default("swiss-navy"),
  clientFontSize: clientFontSizeSchema.default("comfortable"),
  clientSecurityActivityEnabled: z.boolean().default(true),
  clientSecurityActivityShowDeviceMeta: z.boolean().default(true),
  maintenanceMode: z.boolean().default(false),
  maintenanceMessage: z
    .string()
    .trim()
    .max(600)
    .default("Scheduled custodial maintenance is underway. Client transactions are temporarily paused."),
  globalNoticeEnabled: z.boolean().default(false),
  globalNoticeTitle: z.string().trim().max(160).default(""),
  globalNoticeMessage: z.string().trim().max(1000).default(""),
  globalNoticeSeverity: noticeSeveritySchema.default("info"),
  marketTradingEnabled: z.boolean().default(false),
  liveMarketValuationEnabled: z.boolean().default(true),
  marketPausedMessage: z
    .string()
    .trim()
    .max(400)
    .default("Trading is currently paused. Please contact your advisor."),
  applicationsOpen: z.boolean().default(true),
  cardsFeatureEnabled: z.boolean().default(true),
  investmentsFeatureEnabled: z.boolean().default(true),
  fixedTermsFeatureEnabled: z.boolean().default(true),
  fixedTermSubscriptionsEnabled: z.boolean().default(true),
  wiresFeatureEnabled: z.boolean().default(true),
  institutionalTransfersEnabled: z.boolean().default(true),
  accountOpeningEnabled: z.boolean().default(true),
  defaultSessionTimeoutMinutes: z.union([z.literal(5), z.literal(10), z.literal(15), z.literal(25)]).default(25),
  twoFactorCodeToleranceSeconds: z.coerce.number().int().min(30).max(300).default(60),
  defaultMfaChallengeTtlMinutes: z.coerce.number().int().min(1).max(1440).default(5),
  defaultMfaSetupTtlMinutes: z.coerce.number().int().min(2).max(10080).default(10),
  defaultMfaSessionTtlHours: z.coerce.number().int().min(1).max(720).default(8),
  requireDualAdminForHighRiskActions: z.boolean().default(false),
  highRiskWireThreshold: z.coerce.number().finite().positive().default(50000),
  earlyReleasePolicy: earlyReleasePolicySchema.default(DEFAULT_EARLY_RELEASE_POLICY),
});

export type PlatformSettings = z.infer<typeof platformSettingsSchema>;

export const DEFAULT_PLATFORM_SETTINGS: PlatformSettings = {
  portalName: "Veritas Wealth",
  portalTagline: "Private Banking",
  advisorName: "Private Advisor",
  advisorEmail: "veritaswealth@accountant.com",
  siteTheme: "swiss-navy",
  clientFontSize: "comfortable",
  clientSecurityActivityEnabled: true,
  clientSecurityActivityShowDeviceMeta: true,
  maintenanceMode: false,
  maintenanceMessage: "Scheduled custodial maintenance is underway. Client transactions are temporarily paused.",
  globalNoticeEnabled: false,
  globalNoticeTitle: "",
  globalNoticeMessage: "",
  globalNoticeSeverity: "info",
  marketTradingEnabled: false,
  liveMarketValuationEnabled: true,
  marketPausedMessage: "Trading is currently paused. Please contact your advisor.",
  applicationsOpen: true,
  cardsFeatureEnabled: true,
  investmentsFeatureEnabled: true,
  fixedTermsFeatureEnabled: true,
  fixedTermSubscriptionsEnabled: true,
  wiresFeatureEnabled: true,
  institutionalTransfersEnabled: true,
  accountOpeningEnabled: true,
  defaultSessionTimeoutMinutes: 25,
  twoFactorCodeToleranceSeconds: 60,
  defaultMfaChallengeTtlMinutes: 5,
  defaultMfaSetupTtlMinutes: 10,
  defaultMfaSessionTtlHours: 8,
  requireDualAdminForHighRiskActions: false,
  highRiskWireThreshold: 50000,
  earlyReleasePolicy: DEFAULT_EARLY_RELEASE_POLICY,
};

export const CARD_FULFILLMENT_STATUSES = ["ordered", "in_production", "shipped", "delivered", "activated"] as const;
export type CardFulfillmentStatus = (typeof CARD_FULFILLMENT_STATUSES)[number];

export type ClientCardRecord = {
  id: number;
  userId: number;
  accountId: number | null;
  cardKind: CardKind;
  label: string;
  last4: string;
  expiry: string;
  network: CardNetwork;
  status: CardStatus;
  fraudProtection: boolean;
  dailyLimit: string;
  onlinePayments: boolean;
  internationalSpend: boolean;
  fulfillmentStatus?: CardFulfillmentStatus;
  pinSet?: boolean;
  adminNotes: string | null;
  shippingStatus?: "ordered" | "manufacturing" | "shipped" | "delivered";
  shippingCarrier?: string | null;
  shippingTrackingNumber?: string | null;
  estimatedDelivery?: string | null;
  createdAt: string;
  userName?: string;
  userEmail?: string;
  userClientRef?: string | null;
  accountLabel?: string | null;
};

export type EffectiveClientControls = {
  platform: PlatformSettings;
  features: ClientFeatureFlags;
  notice: ClientNotice;
  effective: ClientFeatureFlags;
};

export function resolveEffectiveLiveValuation(
  platform: PlatformSettings,
  features: Pick<ClientFeatureFlags, "liveValuationMode">,
): boolean {
  if (features.liveValuationMode === "live") return true;
  if (features.liveValuationMode === "fixed") return false;
  return platform.liveMarketValuationEnabled !== false;
}

export function resolveEffectiveFeatures(
  platform: PlatformSettings,
  features: ClientFeatureFlags,
): ClientFeatureFlags {
  const canWireDomestic = platform.wiresFeatureEnabled && features.canWireExternal && features.canWireDomestic;
  const canWireInternational = platform.wiresFeatureEnabled && features.canWireExternal && features.canWireInternational;
  const canWireExternal = canWireDomestic || canWireInternational;

  const canViewInvestments = platform.investmentsFeatureEnabled && features.canViewInvestments;
  const canViewFixedTerms = platform.fixedTermsFeatureEnabled && features.canViewFixedTerms;
  const canSubscribeFixedTerms =
    canViewFixedTerms && platform.fixedTermSubscriptionsEnabled && features.canSubscribeFixedTerms;
  const canRequestEarlyFixedTermExit =
    canViewFixedTerms &&
    (platform.earlyReleasePolicy?.enabled ?? true) &&
    features.canRequestEarlyFixedTermExit;
  const canRedeemMaturedFixedTerms = canViewFixedTerms && features.canRedeemMaturedFixedTerms;
  const canBuyInvestments =
    platform.investmentsFeatureEnabled &&
    platform.marketTradingEnabled &&
    features.canTradeInvestments &&
    features.canBuyInvestments;
  const canSellInvestments =
    platform.investmentsFeatureEnabled &&
    platform.marketTradingEnabled &&
    features.canTradeInvestments &&
    features.canSellInvestments;
  const canTradeInvestments = canBuyInvestments || canSellInvestments;

  const canAccessCards = platform.cardsFeatureEnabled && features.canAccessCards;
  const canViewSecurityActivity = platform.clientSecurityActivityEnabled && features.canViewSecurityActivity;
  const canEditKyc = features.canViewKycTab && features.canEditKyc;
  const canUseLiveChat = features.canUseLiveChat;

  return {
    canViewAccounts: features.canViewAccounts,
    canOpenAccounts: platform.accountOpeningEnabled && features.canOpenAccounts,
    canCloseOwnAccounts: features.canCloseOwnAccounts,
    canViewTransactions: features.canViewTransactions,
    canViewInvestments,
    canViewFixedTerms,
    canSubscribeFixedTerms,
    canRequestEarlyFixedTermExit,
    canRedeemMaturedFixedTerms,
    canViewMarketWatch: canViewInvestments && features.canViewMarketWatch,
    canViewPortfolioPerformance: canViewInvestments && features.canViewPortfolioPerformance,
    canAccessCards,
    canViewKycTab: features.canViewKycTab,
    canViewSupportTab: features.canViewSupportTab,
    canViewInboxTab: features.canViewInboxTab,
    canUseLiveChat,
    canUseAiAssistant: canUseLiveChat && features.canUseAiAssistant,
    canViewFeeStatements: features.canViewFeeStatements,
    showQuickMoveFunds: features.showQuickMoveFunds,
    showAdvisorContactCard: features.showAdvisorContactCard,
    forceHideBalances: features.forceHideBalances,
    lockClientThemeAndFont: features.lockClientThemeAndFont,
    liveValuationMode: features.liveValuationMode,
    canTransferInternal: features.canTransferInternal,
    requireApprovalForInternalTransfers:
      features.canTransferInternal && features.requireApprovalForInternalTransfers,
    canWireExternal,
    canWireDomestic,
    canWireInternational,
    requireWireReference: canWireExternal && features.requireWireReference,
    canAddBeneficiaries: platform.wiresFeatureEnabled && features.canAddBeneficiaries,
    canDeleteBeneficiaries: platform.wiresFeatureEnabled && features.canDeleteBeneficiaries,
    autoApproveBeneficiaries:
      platform.wiresFeatureEnabled && features.canAddBeneficiaries && features.autoApproveBeneficiaries,
    autoApproveWires: canWireExternal && features.autoApproveWires,
    autoApproveAccountRequests:
      platform.accountOpeningEnabled && features.canOpenAccounts && features.autoApproveAccountRequests,
    canInstitutionalTransfer: platform.institutionalTransfersEnabled && features.canInstitutionalTransfer,
    canTradeInvestments,
    canBuyInvestments,
    canSellInvestments,
    dailyWireLimit: features.dailyWireLimit,
    maxSingleWireAmount: features.maxSingleWireAmount,
    dailyInternalTransferLimit: features.dailyInternalTransferLimit,
    maxSavedBeneficiaries: features.maxSavedBeneficiaries,
    maxTradeAmount: features.maxTradeAmount,
    canRequestNewCards: canAccessCards && features.canRequestNewCards && features.allowedCardKinds.length > 0,
    canManageOwnCards: canAccessCards && features.canManageOwnCards,
    canLockOwnCardsOnly: features.canLockOwnCardsOnly,
    maxCardDailyLimit: features.maxCardDailyLimit,
    allowedCardKinds: features.allowedCardKinds,
    canRevealCardDetails: canAccessCards && features.canRevealCardDetails,
    canExportStatements: features.canExportStatements,
    canViewDocumentVault: features.canViewDocumentVault,
    canScheduleRecurringTransfers: features.canTransferInternal && features.canScheduleRecurringTransfers,
    canPlaceLimitOrders: canTradeInvestments && features.canPlaceLimitOrders,
    canDisputeTransactions: features.canViewTransactions && features.canDisputeTransactions,
    canEditContactDetails: features.canEditContactDetails,
    canEditPreferences: features.canEditPreferences,
    canEditKyc,
    canUploadKycDocuments: canEditKyc && features.canUploadKycDocuments,
    canViewSecurityActivity,
    canChangePassword: features.canChangePassword,
    canDisable2fa: features.canDisable2fa,
    canManageSessions: canViewSecurityActivity && features.canManageSessions,
    lockSecurityPreferences: features.lockSecurityPreferences,
    forcePasswordChange: features.forcePasswordChange,
    require2faEnrollment: features.require2faEnrollment,
    bypassMaintenance: features.bypassMaintenance,
  };
}
