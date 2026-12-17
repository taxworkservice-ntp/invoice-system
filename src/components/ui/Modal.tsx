import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { isTopModal, pushModal, removeModal } from "../../lib/modalStack";

interface ModalProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  children: React.ReactNode;
  className?: string;
  size?: "md" | "lg" | "xl" | "full";
  /** Opt-in mobile bottom-sheet alignment (used by the DN line editor). */
  sheetOnMobile?: boolean;
}

let openModalCount = 0;

const sizeClasses: Record<NonNullable<ModalProps["size"]>, string> = {
  md: "max-w-lg",
  lg: "max-w-2xl",
  xl: "max-w-4xl",
  full: "max-w-full",
};

export function Modal({
  open,
  onClose,
  title,
  children,
  className = "",
  size = "md",
  sheetOnMobile = false,
}: ModalProps) {
  const wasOpen = useRef(false);
  const [modalToken] = useState(() => Symbol("modal"));

  useEffect(() => {
    if (!open) return;

    if (!wasOpen.current) {
      wasOpen.current = true;
      openModalCount++;
      document.body.style.overflow = "hidden";
    }

    return () => {
      if (wasOpen.current) {
        wasOpen.current = false;
        openModalCount--;
        if (openModalCount <= 0) {
          openModalCount = 0;
          document.body.style.overflow = "";
        }
      }
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    pushModal(modalToken);
    return () => removeModal(modalToken);
  }, [open, modalToken]);

  useEffect(() => {
    if (!open) return;
    function handleEsc(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      if (!isTopModal(modalToken)) return;
      onClose();
    }
    document.addEventListener("keydown", handleEsc);
    return () => document.removeEventListener("keydown", handleEsc);
  }, [open, onClose, modalToken]);

  if (!open) return null;

  return createPortal(
    <div
      className={`fixed inset-0 z-50 flex justify-center ${
        sheetOnMobile ? "items-end md:items-center" : "items-center"
      }`}
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <div className="absolute inset-0 bg-black/30 animate-overlay-in" onClick={onClose} />
      <div
        className={`relative bg-white border-[0.5px] border-card-border rounded-t-card md:rounded-card w-full ${sizeClasses[size]} ${
          sheetOnMobile ? "max-h-[92vh] md:max-h-[85vh]" : "max-h-[85vh]"
        } overflow-y-auto p-5 shadow-overlay animate-modal-in ${className}`}
      >
        {title && (
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-title font-semibold text-ink-900">{title}</h2>
            <button
              type="button"
              onClick={onClose}
              aria-label="ปิด"
              className="flex h-11 w-11 items-center justify-center rounded-full text-title leading-none text-ink-400 transition-colors hover:bg-ink-50 hover:text-ink-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 md:h-8 md:w-8"
            >
              &times;
            </button>
          </div>
        )}
        {children}
      </div>
    </div>,
    document.body,
  );
}
