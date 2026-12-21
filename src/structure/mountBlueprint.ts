// A solved XY profile is extruded from z=0 to z=t. The cylindrical
// proxy's local +Y axis must follow the plate normal through its bore.
export function mountBlueprint(values:{w:number;h:number;t:number;bore:number;pin:number}){
  const {w,h,t,bore,pin}=values
  if(!Object.values(values).every(v=>Number.isFinite(v)&&v>0&&v<=100000))return ''
  const center='pos=['+w/2+','+h/2+','+t/2+']'
  return [
    '[meta]','name="Mount"','units="mm"','[envelope]','shape="box"','width='+w,'height='+h,'depth='+t,
    '[vars]','plate_w='+w,'plate_h='+h,'plate_t='+t,'peg_d='+pin,'wall_x='+((w-bore)/2),
    '[[parts]]','id="plate"','role="frame"','label="Plate"','layer="plate"','shape="box"',
    center,'size=["plate_w","plate_h","plate_t"]',
    '[[parts]]','id="pin"','role="fastener"','label="Pin"','layer="pin"','shape="cylinder"',
    center,'rot_deg=[90,0,0]','size=["peg_d",'+t*1.5+',"peg_d"]',
    '[[constraints]]','kind="peg_socket"','id="mount_fit"','peg="pin"','socket="plate"',
    'insertion_axis=[0,0,1]','insertion_depth="plate_t"','nominal="sketch_mount_bore_d"',
    'clearance_basis="diametral"','peg_diameter="peg_d"','socket_diameter="sketch_mount_bore_d"',
    'fit_class="clearance"','min_clearance=0.05','max_clearance=0.40',
    '[[sketches]]','id="mount"','plane="xy"','extrude_depth="plate_t"','profile=["base","outer","top","inner"]',
    'points=[{id="a",x=0,y=0,fixed=true},{id="b",x='+w+',y=0},{id="c",x='+w+',y='+h+'},{id="d",x=0,y='+h+'},',
    '{id="hub",x='+w/2+',y='+h/2+',fixed=true},{id="u",x="wall_x",y=0,fixed=true},{id="v",x="wall_x",y='+h+',fixed=true}]',
    'circles=[{id="bore",center="hub",radius='+bore*.48+',role="hole"}]',
    'lines=[{id="base",a="a",b="b"},{id="outer",a="b",b="c"},{id="top",a="c",b="d"},{id="inner",a="d",b="a"},{id="datum",a="u",b="v"}]',
    'constraints=[{kind="horizontal",a="a",b="b"},{kind="distance",a="a",b="b",value="plate_w"},',
    '{kind="perpendicular",l1="base",l2="outer"},{kind="distance",a="b",b="c",value="plate_h"},',
    '{kind="parallel",l1="top",l2="base"},{kind="vertical",a="d",b="a"},{kind="tangent_line_circle",line="datum",circle="bore"}]',''
  ].join('\n')
}
