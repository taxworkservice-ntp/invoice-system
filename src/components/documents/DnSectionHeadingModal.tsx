import { useEffect, useId, useRef, useState } from "react";
import { Modal } from "../ui/Modal";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { isValidDnSectionHeading, normalizeDnSectionHeading } from "../../lib/dnSectionHeading";

export interface DnSectionHeadingModalProps {
  open: boolean;
  /** Prefill when opening (add creates a fresh heading, so normally empty). */
  initialValue?: string;
  onClose: () => void;
  /** Called with the trimmed, non-empty heading text. */
  onConfirm: (value: string) => void;
}

/**
 * Small add-SO-heading panel shared by both delivery-note forms. Keeps the
 * new marker named from the start instead of inserting a blank amber card.
 */
export function DnSectionHeadingModal({
  open,
  initialValue = "",
  onClose,
  onConfirm,
}: DnSectionHeadingModalProps) {
  const [value, setValue] = useState(initialValue);
  const inputRef = useRef<HTMLInputElement>(null);
  const fieldId = useId();
  const hintId = `${fieldId}-hint`;
  const valid = isValidDnSectionHeading(value);

  useEffect(() => {
    if (!open) return;
    setValue(initialValue);
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [open, initialValue]);

  const submit = () => {
    const heading = normalizeDnSectionHeading(value);
    if (!heading) return;
    onConfirm(heading);
  };

  return (
    <Modal open={open} onClose={onClose} title="เพิ่มหัวข้อ SO" size="md">
      <form
        className="space-y-3"
        aria-label="เพิ่มหัวข้อ SO"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <p className="text-label leading-5 text-ink-500">
          ใช้แบ่งรายการส่งของตามเลข SO หรือชื่องาน — เหมาะเมื่อส่งหลายงานในใบเดียว
          รายการที่เพิ่มในหัวข้อนี้จะพิมพ์อยู่ใต้หัวข้อนี้
        </p>
        <div>
          <Input
            ref={inputRef}
            id={fieldId}
            label="เลข SO หรือชื่องาน"
            placeholder="เช่น SO-2026-001 หรือ งานติดตั้งรอบ 1"
            value={value}
            onChange={(event) => setValue(event.target.value)}
            aria-describedby={hintId}
            autoComplete="off"
          />
          <p id={hintId} className="mt-1 text-label leading-4 text-ink-400">
            เว้นว่างไม่ได้ — ต้องมีชื่อหัวข้อก่อนเพิ่มรายการ
          </p>
        </div>
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button
            type="button"
            variant="secondary"
            className="w-full justify-center sm:w-auto"
            onClick={onClose}
          >
            ยกเลิก
          </Button>
          <Button type="submit" className="w-full justify-center sm:w-auto" disabled={!valid}>
            เพิ่มหัวข้อ
          </Button>
        </div>
      </form>
    </Modal>
  );
}
