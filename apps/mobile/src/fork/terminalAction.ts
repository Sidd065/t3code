export const terminalAction = (onPress: () => void) =>
  ({ accessibilityLabel: "Terminals", icon: "terminal", onPress }) as const;
