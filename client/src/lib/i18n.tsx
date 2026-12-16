import { createContext, useContext, useEffect, useState, useCallback, type ReactNode } from "react";
import { SUPPORTED_LANGUAGES, type SupportedLanguage } from "@shared/client-settings";

const STORAGE_KEY = "vw_preferred_language";

const TRANSLATIONS: Record<SupportedLanguage, Record<string, string>> = {
  en: {
    "nav.dashboard": "Overview",
    "nav.accounts": "Accounts",
    "nav.investments": "Wealth & Investments",
    "nav.transfers": "Transfers & Wires",
    "nav.transactions": "Transactions",
    "nav.cards": "Cards",
    "nav.settings": "Settings & Custody",
    "nav.signOut": "Sign Out",
    "common.loading": "Loading...",
    "common.save": "Save Changes",
    "common.cancel": "Cancel",
    "common.downloadPdf": "Download PDF",
    "common.exportCsv": "Export CSV",
    "common.status": "Status",
    "common.amount": "Amount",
    "common.date": "Date",
    "common.currency": "Currency",
    "settings.language": "Portal Language",
    "settings.languageDesc": "Choose your preferred display language across your banking portal.",
    "settings.statements": "Monthly Statements & Tax Letters",
    "settings.beneficiaries": "Beneficiaries (TOD / POD)",
    "settings.authorizedViewers": "Authorized Viewers & Advisors",
    "settings.documentVault": "Encrypted Document Vault",
    "settings.pushNotifications": "Browser Push Alerts",
    "transfers.standingOrders": "Standing Orders",
    "investments.portfolioAnalytics": "Portfolio Analytics & Tax Lots",
    "investments.limitOrders": "Limit / Stop / GTC Orders",
    "investments.watchlist": "Price-Alert Watchlist",
  },
  fr: {
    "nav.dashboard": "Aperçu",
    "nav.accounts": "Comptes",
    "nav.investments": "Patrimoine & Placements",
    "nav.transfers": "Virements & Transferts",
    "nav.transactions": "Opérations",
    "nav.cards": "Cartes",
    "nav.settings": "Paramètres & Conservation",
    "nav.signOut": "Déconnexion",
    "common.loading": "Chargement...",
    "common.save": "Enregistrer",
    "common.cancel": "Annuler",
    "common.downloadPdf": "Télécharger PDF",
    "common.exportCsv": "Exporter CSV",
    "common.status": "Statut",
    "common.amount": "Montant",
    "common.date": "Date",
    "common.currency": "Devise",
    "settings.language": "Langue du portail",
    "settings.languageDesc": "Choisissez la langue d’affichage de votre portail bancaire privé.",
    "settings.statements": "Relevés mensuels & Attestations fiscales",
    "settings.beneficiaries": "Bénéficiaires (TOD / POD)",
    "settings.authorizedViewers": "Observateurs autorisés & Conseillers",
    "settings.documentVault": "Coffre-fort documentaire chiffré",
    "settings.pushNotifications": "Notifications Push navigateur",
    "transfers.standingOrders": "Virements permanents",
    "investments.portfolioAnalytics": "Analyse de portefeuille & Lots fiscaux",
    "investments.limitOrders": "Ordres Limite / Stop / GTC",
    "investments.watchlist": "Liste de suivi & Alertes de cours",
  },
  de: {
    "nav.dashboard": "Übersicht",
    "nav.accounts": "Konten",
    "nav.investments": "Vermögen & Anlagen",
    "nav.transfers": "Überweisungen",
    "nav.transactions": "Transaktionen",
    "nav.cards": "Karten",
    "nav.settings": "Einstellungen & Verwahrung",
    "nav.signOut": "Abmelden",
    "common.loading": "Wird geladen...",
    "common.save": "Änderungen speichern",
    "common.cancel": "Abbrechen",
    "common.downloadPdf": "PDF herunterladen",
    "common.exportCsv": "CSV exportieren",
    "common.status": "Status",
    "common.amount": "Betrag",
    "common.date": "Datum",
    "common.currency": "Währung",
    "settings.language": "Portalsprache",
    "settings.languageDesc": "Wählen Sie Ihre bevorzugte Anzeigesprache im Private-Banking-Portal.",
    "settings.statements": "Monatsauszüge & Steuerbescheinigungen",
    "settings.beneficiaries": "Begünstigte (TOD / POD)",
    "settings.authorizedViewers": "Bevollmächtigte & Berater",
    "settings.documentVault": "Verschlüsselter Dokumententresor",
    "settings.pushNotifications": "Browser-Push-Benachrichtigungen",
    "transfers.standingOrders": "Daueraufträge",
    "investments.portfolioAnalytics": "Portfolioanalyse & Steuerlose",
    "investments.limitOrders": "Limit- / Stop- / GTC-Orders",
    "investments.watchlist": "Beobachtungsliste & Kursalarme",
  },
  es: {
    "nav.dashboard": "Resumen",
    "nav.accounts": "Cuentas",
    "nav.investments": "Patrimonio e Inversiones",
    "nav.transfers": "Transferencias y Giros",
    "nav.transactions": "Movimientos",
    "nav.cards": "Tarjetas",
    "nav.settings": "Ajustes y Custodia",
    "nav.signOut": "Cerrar sesión",
    "common.loading": "Cargando...",
    "common.save": "Guardar cambios",
    "common.cancel": "Cancelar",
    "common.downloadPdf": "Descargar PDF",
    "common.exportCsv": "Exportar CSV",
    "common.status": "Estado",
    "common.amount": "Importe",
    "common.date": "Fecha",
    "common.currency": "Divisa",
    "settings.language": "Idioma del portal",
    "settings.languageDesc": "Elija su idioma preferido para el portal de banca privada.",
    "settings.statements": "Extractos mensuales y Cartas fiscales",
    "settings.beneficiaries": "Beneficiarios (TOD / POD)",
    "settings.authorizedViewers": "Observadores autorizados y Asesores",
    "settings.documentVault": "Bóveda documental cifrada",
    "settings.pushNotifications": "Alertas Push del navegador",
    "transfers.standingOrders": "Órdenes permanentes",
    "investments.portfolioAnalytics": "Analítica de cartera y Lotes fiscales",
    "investments.limitOrders": "Órdenes Limit / Stop / GTC",
    "investments.watchlist": "Lista de seguimiento y Alertas",
  },
};

export const LANGUAGE_LABELS: Record<SupportedLanguage, string> = {
  en: "English",
  fr: "Français",
  de: "Deutsch",
  es: "Español",
};

type LanguageContextValue = {
  language: SupportedLanguage;
  setLanguage: (lang: SupportedLanguage) => void;
  t: (key: string, fallback?: string) => string;
};

const LanguageContext = createContext<LanguageContextValue>({
  language: "en",
  setLanguage: () => {},
  t: (key, fallback) => TRANSLATIONS.en[key] || fallback || key,
});

export function normalizeLanguage(raw: unknown): SupportedLanguage {
  return SUPPORTED_LANGUAGES.includes(raw as SupportedLanguage)
    ? (raw as SupportedLanguage)
    : "en";
}

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [language, setLanguageState] = useState<SupportedLanguage>(() => {
    if (typeof window === "undefined") return "en";
    try {
      return normalizeLanguage(window.localStorage.getItem(STORAGE_KEY));
    } catch {
      return "en";
    }
  });

  const setLanguage = useCallback((next: SupportedLanguage) => {
    const clean = normalizeLanguage(next);
    setLanguageState(clean);
    if (typeof window !== "undefined") {
      try {
        window.localStorage.setItem(STORAGE_KEY, clean);
      } catch {
        // ignore storage restrictions
      }
      document.documentElement.lang = clean;
    }
  }, []);

  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.lang = language;
    }
  }, [language]);

  const t = useCallback(
    (key: string, fallback?: string) => {
      return TRANSLATIONS[language]?.[key] ?? TRANSLATIONS.en[key] ?? fallback ?? key;
    },
    [language],
  );

  return (
    <LanguageContext.Provider value={{ language, setLanguage, t }}>
      {children}
    </LanguageContext.Provider>
  );
}

export function useLanguage() {
  return useContext(LanguageContext);
}
