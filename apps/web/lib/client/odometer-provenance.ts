export type OdometerProvenance = "manual" | "bmw";

export function odometerProvenanceLabel(provenance: OdometerProvenance): "Manual" | "BMW" {
  return provenance === "manual" ? "Manual" : "BMW";
}
