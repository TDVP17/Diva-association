export const PRIVATE_TONTINE_CONFIG_ID = "private_tontine_config";

export interface PrivateTontineActionOption {
  key: string;
  label: string;
  description: string;
  enabledByAdmin: boolean;
  defaultSelected: boolean;
}

export interface PrivateTontineCountryOption {
  code: string;
  flag: string;
  label: string;
  currency: string;
  currencyLabel: string;
  currencyShort: string;
  enabledByAdmin: boolean;
}

export interface PrivateTontineCreationConfig {
  minSlots: number;
  maxSlotsLimit: number;
  minAmount: number;
  maxAmount: number;
  allowedCountries: PrivateTontineCountryOption[];
  actions: PrivateTontineActionOption[];
}

export const DEFAULT_PRIVATE_COUNTRIES: PrivateTontineCountryOption[] = [
  {
    code: "CM",
    flag: "🇨🇲",
    label: "Cameroun",
    currency: "XAF",
    currencyLabel: "FCFA (XAF)",
    currencyShort: "FCFA",
    enabledByAdmin: true,
  },
  {
    code: "CI",
    flag: "🇨🇮",
    label: "Côte d'Ivoire",
    currency: "XOF",
    currencyLabel: "FCFA (XOF)",
    currencyShort: "FCFA",
    enabledByAdmin: false,
  },
  {
    code: "SN",
    flag: "🇸🇳",
    label: "Sénégal",
    currency: "XOF",
    currencyLabel: "FCFA (XOF)",
    currencyShort: "FCFA",
    enabledByAdmin: false,
  },
  {
    code: "FR",
    flag: "🇫🇷",
    label: "France",
    currency: "EUR",
    currencyLabel: "EUR (€)",
    currencyShort: "€",
    enabledByAdmin: false,
  },
];

export const DEFAULT_PRIVATE_TONTINE_CONFIG: PrivateTontineCreationConfig = {
  minSlots: 2,
  maxSlotsLimit: 100,
  minAmount: 1_000,
  maxAmount: 5_000_000,
  allowedCountries: DEFAULT_PRIVATE_COUNTRIES,
  actions: [
    {
      key: "allow_fines",
      label: "Amendes de retard",
      description: "Appliquer automatiquement une amende en cas de retard de paiement.",
      enabledByAdmin: true,
      defaultSelected: true,
    },
    {
      key: "allow_random_draw",
      label: "Tirage au sort aléatoire",
      description: "Permettre au propriétaire de lancer un tirage au sort automatique de l'ordre de bouffe.",
      enabledByAdmin: true,
      defaultSelected: true,
    },
    {
      key: "allow_manual_order",
      label: "Classement manuel de l'ordre de passage",
      description: "Permettre au propriétaire de définir ou réordonner manuellement l'ordre des tours.",
      enabledByAdmin: true,
      defaultSelected: true,
    },
    {
      key: "allow_announcements",
      label: "Annonces aux membres",
      description: "Envoyer des messages d'annonce à tous les participants de la cotisation privée.",
      enabledByAdmin: true,
      defaultSelected: true,
    },
    {
      key: "allow_wallet_auto",
      label: "Prélèvement automatique Portefeuille (J-1)",
      description: "Cotiser automatiquement la veille depuis le Portefeuille DIVA Asso si le solde est suffisant.",
      enabledByAdmin: true,
      defaultSelected: true,
    },
    {
      key: "allow_multi_slots",
      label: "Plusieurs noms par membre",
      description: "Autoriser un membre à prendre plusieurs places (noms) dans cette cotisation privée.",
      enabledByAdmin: true,
      defaultSelected: false,
    },
    {
      key: "allow_emergency_fund",
      label: "Caisse de secours optionnelle",
      description: "Autoriser le créateur à activer une caisse de secours isolée pour les membres de sa cotisation.",
      enabledByAdmin: true,
      defaultSelected: false,
    },
    {
      key: "allow_custom_penalty_split",
      label: "Partage personnalisé des amendes",
      description: "Autoriser le créateur à définir le pourcentage d'amende reversé au bénéficiaire retardé (0 % à 100 %).",
      enabledByAdmin: true,
      defaultSelected: true,
    },
    {
      key: "allow_custom_payout_split",
      label: "Répartition personnalisée des frais additionnels",
      description: "Autoriser le créateur à choisir quel pourcentage des frais additionnels entre dans la bouffe vs son portefeuille.",
      enabledByAdmin: true,
      defaultSelected: true,
    },
  ],
};
