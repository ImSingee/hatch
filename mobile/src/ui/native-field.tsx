import { Host, TextInput } from '@expo/ui';
import {
  accessibilityLabel,
  lineLimit,
  textFieldStyle,
  foregroundStyle,
  font,
} from '@expo/ui/swift-ui/modifiers';
import type { TextInputProps, TextInputRef } from '@expo/ui';
import { Pressable, View } from 'react-native';
import { useImperativeHandle, useRef, type Ref } from 'react';
import { IconButton, iconButtonTarget } from './button';
import { Glyph } from './glyph';
import { themedStyles, useAccent, usePalette, useTheme } from './theme-context';
import { byLook, controls } from './look';
import { pill } from './theme';
import { useFieldState } from './use-field-state';

export type NativeFieldRef = { getText: () => string };

/** The search field's clear button. */
const CLEAR_SIZE = 36;

const useChrome = themedStyles(
  (t) =>
    ({
      // iOS: a rounded field on a card. Material 3: an outlined text
      // field on the ground.
      box: {
        backgroundColor: byLook({
          ios: t.palette.card,
          android: 'transparent',
        }),
        borderColor: t.palette.input,
        borderWidth: 1,
        borderRadius: byLook({ ios: t.radii.md, android: t.radii.xs }),
        paddingHorizontal: 16,
        paddingVertical: byLook({ ios: 13, android: 15 }),
      },
      // iOS: the search bar's grey rounded field. Material 3: a search
      // bar, a full pill.
      search: {
        backgroundColor: t.palette.sunken,
        borderColor: t.palette.sunken,
        borderWidth: 1,
        borderRadius: byLook({ ios: t.radii.sm, android: pill }),
        paddingLeft: byLook({ ios: 10, android: 16 }),
        paddingRight: 4,
        paddingVertical: byLook({ ios: 0, android: 6 }),
      },
      bare: { paddingHorizontal: 4, paddingVertical: 8 },
    }) as const,
);

export function NativeField({
  ref,
  label,
  value,
  onChange,
  placeholder,
  unavailable,
  multiline,
  maxLength,
  keyboardType,
  onSubmitEditing,
  variant = 'box',
}: {
  ref?: Ref<NativeFieldRef>;
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  unavailable?: boolean;
  multiline?: boolean;
  maxLength?: number;
  keyboardType?: TextInputProps['keyboardType'];
  onSubmitEditing?: TextInputProps['onSubmitEditing'];
  variant?: keyof ReturnType<typeof useChrome>;
}) {
  const accent = useAccent();
  const c = usePalette();
  const { appearance } = useTheme();
  const chrome = useChrome();
  const binding = useFieldState(value, onChange);
  const input = useRef<TextInputRef>(null);
  // Native state can advance before its asynchronous onChangeText reaches JS.
  // Submission reads this authoritative snapshot, not the last React event.
  useImperativeHandle(ref, () => ({ getText: () => binding.value.get() }), [
    binding.value,
  ]);
  const search = variant === 'search';
  return (
    <Pressable
      accessible={false}
      focusable={false}
      disabled={unavailable}
      onPress={() => input.current?.focus()}
      style={[
        {
          minHeight: controls.target,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 10,
          opacity: unavailable ? 0.6 : 1,
        },
        chrome[variant],
      ]}
    >
      {search ? (
        <Glyph
          name="search"
          size={byLook({ ios: 15, android: 22 })}
          color={c.inkSoft}
        />
      ) : null}
      <Host
        colorScheme={appearance}
        seedColor={accent.fill}
        matchContents={{ vertical: true }}
        ignoreSafeArea="all"
        style={{ minHeight: 24, flex: 1 }}
      >
        <TextInput
          ref={input}
          {...binding}
          placeholder={placeholder}
          placeholderTextColor={c.inkSoft}
          cursorColor={accent.fill}
          selectionColor={accent.fill}
          editable={!unavailable}
          multiline={multiline}
          maxLength={maxLength}
          keyboardType={keyboardType}
          autoCapitalize={
            keyboardType === 'url' || search ? 'none' : 'sentences'
          }
          autoCorrect={keyboardType !== 'url' && !search}
          autoComplete={keyboardType === 'url' ? 'url' : undefined}
          returnKeyType={
            keyboardType === 'url' ? 'go' : search ? 'search' : undefined
          }
          onSubmitEditing={onSubmitEditing}
          modifiers={[
            accessibilityLabel(label),
            textFieldStyle('plain'),
            foregroundStyle(c.ink),
            font({ textStyle: 'body' }),
            ...(multiline ? [lineLimit({ min: 1, max: 6 })] : []),
          ]}
        />
      </Host>
      {search && value ? (
        <IconButton
          label="Clear search"
          glyph="clear"
          tone="clear"
          size={CLEAR_SIZE}
          onPress={() => onChange('')}
        />
      ) : search ? (
        // Holds the clear button's place, so typing does not change the
        // field's height.
        <View
          style={{
            width: iconButtonTarget(CLEAR_SIZE),
            height: iconButtonTarget(CLEAR_SIZE),
          }}
        />
      ) : null}
    </Pressable>
  );
}
