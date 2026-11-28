import { MobileHeader } from "@/components/mobile-header";
import { MobileNav } from "@/components/mobile-nav";
import { Sidebar } from "@/components/sidebar";
import { vehicleSelectorLabel } from "@mboard/domain";
import { requirePrincipal } from "@/lib/server/session";
import { vehicleService } from "@/lib/server/services";

export default async function DashboardLayout({
  children
}: Readonly<{ children: React.ReactNode }>) {
  const principal = await requirePrincipal();
  const [vehicles, selected] = await Promise.all([
    vehicleService.list(principal),
    vehicleService.selected(principal)
  ]);
  const choices = vehicles.map((vehicle) => ({
    id: vehicle.id,
    label: vehicleSelectorLabel(vehicle)
  }));
  return (
    <div className="min-h-dvh">
      <Sidebar email={principal.email} vehicles={choices} selectedId={selected?.id ?? null} />
      <div className="md:pl-[232px]">
        <MobileHeader vehicleName={selected?.model ?? null} />
        <main className="mx-auto w-full max-w-[1500px] px-4 pb-28 pt-6 sm:px-6 md:min-h-dvh md:px-8 md:pb-10 md:pt-8 lg:px-10">
          {children}
        </main>
      </div>
      <MobileNav selectedVehicleId={selected?.id ?? null} />
    </div>
  );
}
