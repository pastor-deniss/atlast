import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { TextField } from '@/components/ui/text-field';
import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useT } from '@/lib/i18n';
import { COUNTRIES, toE164, type CountryCode } from '@/lib/phone';

/** Country chips + local number. The parent keeps both values; use `toE164` for the full number. */
export function PhoneField({
  countryCode,
  onCountryChange,
  localNumber,
  onLocalNumberChange,
  label,
}: {
  countryCode: CountryCode;
  onCountryChange: (code: CountryCode) => void;
  localNumber: string;
  onLocalNumberChange: (text: string) => void;
  label?: string;
}) {
  const theme = useTheme();
  const t = useT();
  const country = COUNTRIES.find((c) => c.code === countryCode)!;
  const phone = toE164(country.dialCode, localNumber);

  return (
    <>
      <View style={styles.field}>
        <ThemedText type="small" themeColor="textSecondary">
          {t('Country')}
        </ThemedText>
        <View style={styles.chipRow}>
          {COUNTRIES.map((c) => {
            const selected = c.code === countryCode;
            return (
              <Pressable
                key={c.code}
                onPress={() => onCountryChange(c.code)}
                style={[
                  styles.chip,
                  {
                    backgroundColor: selected ? theme.primary : theme.backgroundElement,
                    borderColor: selected ? theme.primary : theme.backgroundSelected,
                  },
                ]}>
                <ThemedText type="small" style={{ color: selected ? theme.onPrimary : theme.text }}>
                  {c.name} ({c.dialCode})
                </ThemedText>
              </Pressable>
            );
          })}
        </View>
      </View>

      <TextField
        label={label ?? t('Phone Number')}
        value={localNumber}
        onChangeText={onLocalNumberChange}
        keyboardType="phone-pad"
        autoComplete="tel"
        placeholder="712 345 678"
        hint={phone || country.dialCode}
      />
    </>
  );
}

const styles = StyleSheet.create({
  field: { gap: Spacing.one },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.one },
  chip: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: Spacing.two,
    paddingVertical: Spacing.one,
  },
});
