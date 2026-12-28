import { AppText as Text } from "../components/ui/AppText";

/** A sentence between the sections of a sheet. */
export function Hint({ children }: { readonly children: string }) {
  return (
    <Text textRole="footnote" className="px-4 text-foreground-muted">
      {children}
    </Text>
  );
}
