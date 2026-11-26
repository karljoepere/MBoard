import { cva, type VariantProps } from "class-variance-authority";
import * as React from "react";

import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-4 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-45",
  {
    defaultVariants: { size: "default", variant: "default" },
    variants: {
      size: {
        default: "h-11",
        icon: "size-11 px-0",
        sm: "h-9 min-h-9 rounded-lg px-3 text-xs"
      },
      variant: {
        default: "bg-primary text-white hover:bg-primary/85",
        ghost: "text-muted hover:bg-white/5 hover:text-foreground",
        outline: "border border-border bg-surface/70 text-foreground hover:border-accent/50",
        subtle: "bg-white/[0.04] text-foreground hover:bg-white/[0.08]"
      }
    }
  }
);

type ButtonProps = React.ButtonHTMLAttributes<HTMLButtonElement> &
  VariantProps<typeof buttonVariants>;

function Button({ className, size, variant, ...props }: ButtonProps) {
  return <button className={cn(buttonVariants({ className, size, variant }))} {...props} />;
}

export { Button, buttonVariants };
