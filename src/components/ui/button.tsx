import { Slot } from "radix-ui";
import type { ComponentProps } from "react";
import styles from "./button.module.css";

type ButtonVariant =
  "primary" | "secondary" | "subtle" | "quiet" | "quiet-primary" | "danger";

type ButtonProps = Omit<ComponentProps<"button">, "className" | "style"> & {
  variant?: ButtonVariant;
  size?: "md" | "sm";
  // Renders the single child element instead of a <button>, for Radix
  // triggers and closes or links that should look like a button.
  asChild?: boolean;
};

export function Button({
  variant = "secondary",
  size = "md",
  asChild = false,
  type = "button",
  ...props
}: ButtonProps) {
  const Comp = asChild ? Slot.Root : "button";
  return (
    <Comp
      className={styles.button}
      data-variant={variant}
      data-size={size}
      {...(asChild ? {} : { type })}
      {...props}
    />
  );
}
