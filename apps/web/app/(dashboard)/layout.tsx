import { MobileHeader } from "@/components/mobile-header";
import { MobileNav } from "@/components/mobile-nav";
import { Sidebar } from "@/components/sidebar";

export default function DashboardLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <div className="min-h-dvh">
      <Sidebar />
      <div className="md:pl-[232px]">
        <MobileHeader />
        <main className="mx-auto w-full max-w-[1500px] px-4 pb-28 pt-6 sm:px-6 md:min-h-dvh md:px-8 md:pb-10 md:pt-8 lg:px-10">
          {children}
        </main>
      </div>
      <MobileNav />
    </div>
  );
}
