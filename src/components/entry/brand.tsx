"use client";

import { BrandMark } from "~/components/shared/brand-mark";
import styles from "./entry.module.css";

export function Brand() {
  return (
    <span className={styles.brand}>
      <BrandMark />
      Caishen
    </span>
  );
}
