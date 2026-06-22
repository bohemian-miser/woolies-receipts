import re

class SizeExtractor:
    @classmethod
    def parse_size(cls, description_string):
        if not description_string:
            return {
                'raw_size_value': None,
                'raw_size_unit': None,
                'std_size_value': None,
                'std_size_unit': None
            }

        desc = description_string.strip()

        # 1. Multiplier pattern: e.g. 4x100ml, 6 x 150g, 4 x 1.25L, 24*375ml
        # Separator must be x, X or *
        mult_match = re.search(
            r'\b(?P<mult>\d+)\s*[xX\*]\s*(?P<val>\d+(?:\.\d+)?)\s*(?P<unit>ml|g|l|kg)\b',
            desc,
            re.IGNORECASE
        )
        if mult_match:
            mult = int(mult_match.group('mult'))
            val = float(mult_match.group('val'))
            unit_raw = mult_match.group('unit')

            raw_unit, std_unit, factor = cls._normalize_unit(unit_raw)

            return {
                'raw_size_value': val,
                'raw_size_unit': raw_unit,
                'std_size_value': round(mult * val * factor, 4),
                'std_size_unit': std_unit
            }

        # 2. Single weight/volume pattern: e.g. 3L, 200g, 750ml, 1.5kg
        single_match = re.search(
            r'\b(?P<val>\d+(?:\.\d+)?)\s*(?P<unit>ml|g|l|kg)\b',
            desc,
            re.IGNORECASE
        )
        if single_match:
            val = float(single_match.group('val'))
            unit_raw = single_match.group('unit')

            raw_unit, std_unit, factor = cls._normalize_unit(unit_raw)

            return {
                'raw_size_value': val,
                'raw_size_unit': raw_unit,
                'std_size_value': round(val * factor, 4),
                'std_size_unit': std_unit
            }

        # 3. Pack/Count pattern: e.g. 12pk, 12 pack, 6 items, 5 each
        count_match = re.search(
            r'\b(?P<val>\d+)\s*(?P<unit>pack|pk|item|each|ea)s?\b',
            desc,
            re.IGNORECASE
        )
        if count_match:
            val = float(count_match.group('val'))
            unit_raw = count_match.group('unit').lower()

            raw_unit, std_unit, factor = cls._normalize_unit(unit_raw)

            return {
                'raw_size_value': val,
                'raw_size_unit': raw_unit,
                'std_size_value': round(val * factor, 4),
                'std_size_unit': std_unit
            }

        # 4. Standalone "each" or "ea" pattern (e.g. "Bananas each")
        each_match = re.search(
            r'\b(each|ea)\b',
            desc,
            re.IGNORECASE
        )
        if each_match:
            return {
                'raw_size_value': None,
                'raw_size_unit': None,
                'std_size_value': 1.0,
                'std_size_unit': 'count'
            }

        return {
            'raw_size_value': None,
            'raw_size_unit': None,
            'std_size_value': None,
            'std_size_unit': None
        }

    @classmethod
    def _normalize_unit(cls, unit_str):
        u = unit_str.lower()
        if u in ('l', 'litres', 'litre'):
            return 'L', 'ml', 1000.0
        elif u in ('ml', 'millilitres'):
            return 'ml', 'ml', 1.0
        elif u in ('kg', 'kilograms'):
            return 'kg', 'g', 1000.0
        elif u in ('g', 'grams'):
            return 'g', 'g', 1.0
        elif u in ('pk', 'pack', 'packs', 'items', 'item'):
            return 'pk', 'count', 1.0
        elif u in ('each', 'ea'):
            return 'pk', 'count', 1.0
        return None, None, 1.0
