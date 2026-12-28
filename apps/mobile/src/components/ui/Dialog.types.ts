export type ConfirmDialogRequest = {
  readonly title: string;
  readonly message?: string;
  readonly cancelText?: string;
  readonly confirmText: string;
  readonly destructive?: boolean;
  readonly onConfirm: () => void;
  readonly onCancel?: () => void;
};

export type TextInputDialogRequest = {
  readonly title: string;
  readonly message?: string;
  /** Android: names the field. Defaults to the title. */
  readonly label?: string;
  readonly placeholder?: string;
  readonly initialValue: string;
  /** Android: what is selected at first. Defaults to the whole text. */
  readonly selection?: { readonly start: number; readonly end: number };
  readonly cancelText?: string;
  readonly confirmText: string;
  readonly onConfirm: (value: string) => void;
  readonly onCancel?: () => void;
};
