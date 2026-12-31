/**
 * Milestone 10a — the BMW option code catalogue (ADR-022). Generic BMW data, not owner data:
 * the code → name list of the BMW AIR report "Optional equipment ex works". Names follow BMW's
 * wording; obvious typos and abbreviations are tidied (owner decision of 6 Dec 2026), and BMW's
 * verbatim wording is kept as `bmwName` so it stays searchable. A code missing from the catalogue
 * is shown as "Name not known" in "Other options" until the user names it. M12i added 24 names for
 * older cars after the existing entries of their group.
 */

export const FACTORY_OPTION_GROUPS = [
  "exterior_wheels",
  "interior_seats",
  "drivetrain",
  "comfort",
  "lights_visibility",
  "assistance_safety",
  "infotainment_connectivity",
  /** Codes that are not in the catalogue. */
  "other",
  /** Collapsed by default on the page. */
  "technical_market"
] as const;
export type FactoryOptionGroup = (typeof FACTORY_OPTION_GROUPS)[number];

export const FACTORY_OPTION_GROUP_LABELS: Record<FactoryOptionGroup, string> = {
  exterior_wheels: "Exterior and wheels",
  interior_seats: "Interior and seats",
  drivetrain: "Drivetrain",
  comfort: "Comfort",
  lights_visibility: "Lights and visibility",
  assistance_safety: "Assistance and safety",
  infotainment_connectivity: "Infotainment and connectivity",
  other: "Other options",
  technical_market: "Technical and market"
};

export type FactoryOptionCatalogueEntry = {
  code: string;
  /** The display name. */
  name: string;
  /** BMW's verbatim wording when the display name tidies it. */
  bmwName?: string;
  group: Exclude<FactoryOptionGroup, "other">;
};

/** Seeded from the BMW AIR report wording; the order within a group is the display order. */
export const FACTORY_OPTION_CATALOGUE: readonly FactoryOptionCatalogueEntry[] = [
  // Exterior and wheels
  {
    code: "02VZ",
    name: "BMW light-alloy wheel M double-spoke 437, jet black",
    bmwName: "BMW LA wheel M dbl. spoke 437 jet black",
    group: "exterior_wheels"
  },
  { code: "0320", name: "Deleted, model lettering", group: "exterior_wheels" },
  {
    code: "0760",
    name: "High-gloss Shadow Line",
    bmwName: "High gloss shadow line",
    group: "exterior_wheels"
  },
  { code: "07M9", name: "Individual option high-gloss Shadow-Line", group: "exterior_wheels" },
  { code: "02PA", name: "Locking wheel bolt", group: "exterior_wheels" },
  { code: "02VB", name: "Tyre pressure display", group: "exterior_wheels" },
  { code: "0338", name: "M Sport package II", group: "exterior_wheels" },
  { code: "0716", name: "M Aerodynamics package II", group: "exterior_wheels" },
  { code: "0788", name: "M light-alloy wheels", group: "exterior_wheels" },
  // Interior and seats
  { code: "0712", name: "M Sports seat", group: "interior_seats" },
  { code: "LEDE", name: "Leather equipment", group: "interior_seats" },
  { code: "04GQ", name: "M seat belts", group: "interior_seats" },
  {
    code: "04MC",
    name: "Interior trim strips, Carbon Fibre",
    bmwName: "Interior trimstrips, Carbon Fibre",
    group: "interior_seats"
  },
  { code: "0459", name: "Seat adjustment, electric, with memory", group: "interior_seats" },
  { code: "0488", name: "Lumbar support, driver and passenger", group: "interior_seats" },
  {
    code: "0490",
    name: "Backrest width adjustment for driver and front passenger",
    group: "interior_seats"
  },
  { code: "0494", name: "Seat heating driver/passenger", group: "interior_seats" },
  { code: "0465", name: "Through-loading system", group: "interior_seats" },
  { code: "0493", name: "Storage compartment package", group: "interior_seats" },
  {
    code: "0423",
    name: "Floor mats, velour",
    bmwName: "Floor mats velours",
    group: "interior_seats"
  },
  { code: "0438", name: "Wood trim", group: "interior_seats" },
  { code: "0441", name: "Smoker's package", group: "interior_seats" },
  { code: "0464", name: "Ski bag", group: "interior_seats" },
  { code: "0473", name: "Front armrest", group: "interior_seats" },
  { code: "0481", name: "Sport seats for driver and front passenger", group: "interior_seats" },
  { code: "0710", name: "M leather steering wheel", group: "interior_seats" },
  { code: "0775", name: "Individual headliner, anthracite", group: "interior_seats" },
  // Drivetrain
  {
    code: "02MK",
    name: "M twin-clutch transmission with Drivelogic",
    bmwName: "M twin-clutch transm. with Drivelogic",
    group: "drivetrain"
  },
  // Comfort
  { code: "0322", name: "Comfort access", group: "comfort" },
  { code: "0534", name: "Automatic air conditioning", group: "comfort" },
  { code: "0544", name: "Cruise control with brake function", group: "comfort" },
  {
    code: "0249",
    name: "Multifunction for steering wheel",
    bmwName: "Multifunction f steering wheel",
    group: "comfort"
  },
  { code: "0521", name: "Rain sensor", group: "comfort" },
  { code: "0575", name: "Additional 12V power socket", group: "comfort" },
  { code: "0302", name: "Alarm system", group: "comfort" },
  { code: "0415", name: "Sunblind for rear window", group: "comfort" },
  // Lights and visibility
  { code: "0552", name: "Adaptive LED headlight", group: "lights_visibility" },
  { code: "0563", name: "Light package", group: "lights_visibility" },
  { code: "05AC", name: "High-beam assistant", group: "lights_visibility" },
  { code: "0430", name: "Interior/outside mirror with auto dip", group: "lights_visibility" },
  {
    code: "0431",
    name: "Interior mirror with automatic dip",
    bmwName: "Interior mirror with automatic-dip",
    group: "lights_visibility"
  },
  { code: "0502", name: "Headlight washer system", group: "lights_visibility" },
  { code: "0520", name: "Fog lights", group: "lights_visibility" },
  { code: "0522", name: "Xenon lights", group: "lights_visibility" },
  { code: "0785", name: "White direction indicator lights", group: "lights_visibility" },
  { code: "0896", name: "Daytime driving lights function", group: "lights_visibility" },
  // Assistance and safety
  { code: "05AS", name: "Driving Assistant", group: "assistance_safety" },
  { code: "0508", name: "Park Distance Control (PDC)", group: "assistance_safety" },
  { code: "03AG", name: "Reversing camera", group: "assistance_safety" },
  { code: "08TH", name: "Road sign detection", group: "assistance_safety" },
  { code: "05DA", name: "Passenger airbag deactivation", group: "assistance_safety" },
  { code: "0428", name: "Warning triangle and first aid kit", group: "assistance_safety" },
  { code: "0210", name: "Dynamic Stability Control (DSC)", group: "assistance_safety" },
  { code: "0470", name: "ISOFIX child seat attachment", group: "assistance_safety" },
  // Infotainment and connectivity
  { code: "0609", name: "Navigation system Professional", group: "infotainment_connectivity" },
  { code: "0674", name: "Hi-Fi system Harman Kardon", group: "infotainment_connectivity" },
  { code: "06NW", name: "Telephony with wireless charging", group: "infotainment_connectivity" },
  { code: "06WD", name: "WLAN Hotspot", group: "infotainment_connectivity" },
  { code: "06AC", name: "Intelligent emergency call", group: "infotainment_connectivity" },
  { code: "06AE", name: "Teleservices", group: "infotainment_connectivity" },
  { code: "06AK", name: "Connected Drive Services", group: "infotainment_connectivity" },
  { code: "06AM", name: "Real-Time Traffic Information", group: "infotainment_connectivity" },
  { code: "06AN", name: "Concierge Services", group: "infotainment_connectivity" },
  { code: "06AP", name: "Remote Services", group: "infotainment_connectivity" },
  { code: "0550", name: "On-board computer", group: "infotainment_connectivity" },
  { code: "0672", name: "CD changer for 6 CDs", group: "infotainment_connectivity" },
  // Technical and market
  {
    code: "08KA",
    name: "Oil service interval 24 months / 30,000 km",
    bmwName: "Oil service interval 24 mths / 30,000 km",
    group: "technical_market"
  },
  { code: "A080", name: "80 Ah AGM battery", group: "technical_market" },
  { code: "08R9", name: "Refrigerant R1234yf", group: "technical_market" },
  {
    code: "0548",
    name: "Kilometre speedometer",
    bmwName: "Kilometre speedo",
    group: "technical_market"
  },
  {
    code: "0230",
    name: "Extra package, EU-specific",
    bmwName: "Extra package, EU-speciifc",
    group: "technical_market"
  },
  { code: "01CA", name: "Selection of COP-relevant vehicles", group: "technical_market" },
  { code: "01CB", name: "CO2 equipment", group: "technical_market" },
  { code: "01DE", name: "Exhaust emission standards EU6 RDE", group: "technical_market" },
  { code: "0698", name: "Area-Code 2 for DVD", group: "technical_market" },
  { code: "0801", name: "German version", group: "technical_market" },
  { code: "0851", name: "Language version German", group: "technical_market" },
  { code: "0879", name: "On-board literature, German", group: "technical_market" },
  { code: "0832", name: "Battery in luggage compartment", group: "technical_market" },
  { code: "0842", name: "Cold-climate version", group: "technical_market" },
  { code: "0863", name: "Europe dealer directory", group: "technical_market" },
  { code: "0885", name: "On-board literature, Swedish", group: "technical_market" }
];

const CATALOGUE_INDEX = new Map(
  FACTORY_OPTION_CATALOGUE.map((entry, index) => [entry.code, index])
);

/** The catalogue entry of an option code (upper-case), or `undefined` for an unknown code. */
export function catalogueEntry(code: string): FactoryOptionCatalogueEntry | undefined {
  const index = CATALOGUE_INDEX.get(code);
  return index === undefined ? undefined : FACTORY_OPTION_CATALOGUE[index];
}

/** The catalogue position of a code (for ordering), or `null` for an unknown code. */
export function cataloguePosition(code: string): number | null {
  return CATALOGUE_INDEX.get(code) ?? null;
}
