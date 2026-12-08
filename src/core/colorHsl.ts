export interface SelectiveHsl {
  hue: number;
  radius: number;
  saturation: number;
  lightness: number;
}

export const DEFAULT_SELECTIVE_HSL: Readonly<SelectiveHsl> = {hue:0,radius:30,saturation:0,lightness:0};

export function isSelectiveHsl(value: unknown): value is SelectiveHsl {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const fields = value as Partial<SelectiveHsl>;
  const between = (number:unknown,min:number,max:number):boolean =>
    typeof number==='number' && Number.isInteger(number) && number>=min && number<=max;
  return between(fields.hue,0,359) && between(fields.radius,1,180)
    && between(fields.saturation,-100,100) && between(fields.lightness,-100,100);
}

export function isIdentitySelectiveHsl(value:SelectiveHsl | undefined):boolean {
  return !value || (value.saturation===0 && value.lightness===0);
}

export function selectiveHslUniform(hsl: SelectiveHsl | undefined): [number, number, number, number] {
  return hsl && !isIdentitySelectiveHsl(hsl)
    ? [hsl.hue / 360, hsl.radius / 360, hsl.saturation / 100, hsl.lightness / 100]
    : [0, 0, 0, 0];
}
