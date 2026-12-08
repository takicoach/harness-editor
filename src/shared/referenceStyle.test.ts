import {expect,it} from 'vitest';
import {approvedCaptionStyleSchema,approvedFrom,OBSERVATION_EXAMPLE,styleObservationSchema,type ObservedCaptionStyle} from './referenceStyle';

it('accepts the example observation and rejects unknown keys and out-of-range values',()=>{
  expect(styleObservationSchema.parse(OBSERVATION_EXAMPLE)).toMatchObject({schemaVersion:'harness-style-observation/1'});
  expect(styleObservationSchema.safeParse({...OBSERVATION_EXAMPLE,extra:1}).success).toBe(false);
  expect(styleObservationSchema.safeParse({...OBSERVATION_EXAMPLE,fill:{color:'white',confidence:0.9}}).success).toBe(false);
  expect(styleObservationSchema.safeParse({...OBSERVATION_EXAMPLE,frames:[]}).success).toBe(false);
});
it('approved keeps only chosen measured fields, and an empty style is refused',()=>{
  const observed:ObservedCaptionStyle={
    color:{value:'#ffdc00',confidence:0.8,source:'pixels',frames:8,adopt:true,reason:''},
    shadow:{value:null,confidence:0.7,source:'ai',frames:8,adopt:true,reason:''},
  };
  expect(approvedFrom(observed,['color','shadow','band'])).toEqual({color:'#ffdc00',shadow:null});
  expect(()=>approvedFrom(observed,['band'])).toThrow();
  expect(approvedCaptionStyleSchema.safeParse({glyphHeightRatio:0.5}).success).toBe(false);
});
