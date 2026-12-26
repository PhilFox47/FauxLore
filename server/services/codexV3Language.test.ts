import test from "node:test";
import assert from "node:assert/strict";
import { collectLanguageIssues, applyLanguageFixes, stripNativeAnnotations, hasUnwantedScript } from "./codexV3Language";
import { normalizeManifest, normalizeEntries } from "./codexV3Knowledge";
import { assembleKnowledge } from "./codexV3";
import { v3Prompt } from "./codexV3Prompts";

test("romanized Japanese names remain canonical with no native-script annotation",()=>{
  const name="Junnosuke Tachibana (橘 淳之介)";
  assert.equal(stripNativeAnnotations(name),"Junnosuke Tachibana");
  assert.equal(stripNativeAnnotations("Nukitashi (抜きゲー（わたし）です)"),"Nukitashi");
  assert.equal(hasUnwantedScript(stripNativeAnnotations(name)),false);
  const manifest=normalizeManifest([{area:"characters",name,priority:"essential"}]);
  const entries=normalizeEntries([{area:"characters",name,
    facts:["A central character"],relatesTo:["Nanase Katagiri (片桐 奈々瀬)"]}],[],"cast");
  assert.equal(manifest[0].name,"Junnosuke Tachibana");
  assert.equal(entries[0].name,"Junnosuke Tachibana");
  assert.deepEqual(entries[0].relatesTo,["Nanase Katagiri"]);
  const untranslated=normalizeEntries([{area:"flavorTexts",name:"（話そ、いっぱい）",facts:["A notable line"]}],[],"audience");
  assert.equal(untranslated.length,1); // Await translation; do not lose the memory.
  assert.equal(collectLanguageIssues({entries:untranslated}).length,1);
});

test("language checks ignore source URLs but find native dialogue and prose",()=>{
  const payload={core:{production:"Credits include 鈴木理人."},entries:[
    {area:"flavorTexts",name:"話そ、いっぱい",facts:["A recognizable line"],
      sourceUrls:["https://jp.example/日本語"]}],
    identity:{sourceUrl:"https://jp.example/日本語"},
  };
  const problems=collectLanguageIssues(payload);
  assert.deepEqual(problems.map(x=>x.path),["core.production","entries.0.name"]);
  const repaired=applyLanguageFixes(payload,[
    {path:"core.production",english:"The credits include Rihito Suzuki."},
    {path:"entries.0.name",english:"Let us talk, a lot."},
  ]);
  assert.equal(collectLanguageIssues(repaired).length,0);
  assert.equal(repaired.identity.sourceUrl,"https://jp.example/日本語");
});

test("review omits unofficial translations instead of creating references",()=>{
  const identity={output:{identity:{title:"Anime",type:"Series",year:2026}},sources:[]};
  const discovery={output:{manifest:[{name:"Nanase Katagiri (片桐 奈々瀬)",area:"characters",priority:"essential"}]},sources:[]};
  const cast={output:{entries:[{area:"characters",name:"Nanase Katagiri (片桐 奈々瀬)",facts:["A central figure"]}]},sources:[]};
  const audience={output:{entries:[{area:"flavorTexts",name:"話そ、いっぱい",facts:["A memorable dialogue exchange"],
    details:{kind:"quote",attribution:"A character"}}]},sources:[]};
  const before=assembleKnowledge({identity,discovery,cast,audience},"Anime");
  assert.deepEqual(collectLanguageIssues(before).map(x=>x.path),["entries.1.name"]);
  assert.throws(()=>assembleKnowledge({identity,discovery,cast,audience,review:{output:{rejectedIds:[],reasons:[]},sources:[]}},"Anime"),/Language review left/);
  const fixes=[{path:"entries.1.name",english:"Let us talk together."}];
  const after=assembleKnowledge({identity,discovery,cast,audience,review:{output:{rejectedIds:[],reasons:[],languageFixes:fixes},sources:[]}},"Anime");
  assert.equal(collectLanguageIssues(after).length,0);
  assert.deepEqual(after.entries.map(e=>e.area),["characters"]);
  assert.equal(after.missing.length,0);
});

test("all research stages require English or original German in Codex output",()=>{
  const subject={title:"Japanese game",mediaType:"Game",year:2018};
  const knowledge=assembleKnowledge({},"Japanese game");
  for (const stage of ["identity","discovery","core","cast","world","story","craft","audience","coverage"] as const) {
    const prompt=v3Prompt(stage,subject,knowledge,[]);
    assert.match(prompt,/LANGUAGE POLICY/);
    assert.match(prompt,/ENGLISH/);
    assert.match(prompt,/German/);
  }
});

test("V3 requires both research receipts and independent selection for references",()=>{
  const source="https://example.org/fan-art";
  const entries=[
    ["Rumi attacks a mannequin at the secret meeting","insider","Comic false alarm"],
    ["Derpy and Sussie echo the tiger and magpie pairing in Korean folk art.","background","Traditional pairing"],
    ["Fans still debate the director's cut.","fandom","Reported fan debate"],
  ].map(([name,referenceType,why],i)=>({area:"flavorTexts",name,details:{kind:"reference",referenceType,why},
    facts:[why],sourceUrls:[i===2?"https://example.org/unseen":source]}));
  const audience={output:{entries},sources:[source]};
  const raw=assembleKnowledge({audience},"Film");
  const prompt=v3Prompt("review",{title:"Film",mediaType:"Movie"},raw,[]);
  assert.match(prompt,/what can the player do/);
  assert.match(prompt,/referenceIds/);
  const review={output:{rejectedIds:[],reasons:[],referenceIds:raw.entries.slice(1).map(e=>e.id)},sources:[]};
  const kb=assembleKnowledge({audience,review},"Film");
  assert.deepEqual(kb.entries.map(e=>e.name),[entries[1].name]);
});

test("SWTOR retellings fail even with fan commentary, source receipts and explicit reviewer approval",()=>{
  const source="https://example.org/discussion";
  const scenes=[
    "Darth Baras loses patience with an interrogation.",
    "The Sith Warrior compliments Baras's lungs.",
    "The Sith Warrior jokingly questions whether Baras works for the Republic.",
    "The Sith Inquisitor asks how anyone can be sure they are not a Colicoid.",
    "The Inquisitor tells Khem Val to eat an irritating overseer.",
    "The Inquisitor can make a captive sing between shocks.",
  ];
  const why="Fans repeatedly single out the contrast in delivery as community shorthand.";
  for (const referenceType of ["insider","background","fandom"]) {
    const audience={sources:[source],output:{entries:scenes.map(name=>({
      area:"flavorTexts",name,details:{kind:"reference",referenceType,why},facts:[why],sourceUrls:[source],
    }))}};
    const raw=assembleKnowledge({audience},"SWTOR");
    const prompt=v3Prompt("review",{title:"SWTOR",mediaType:"Game"},raw,[]);
    assert.ok(!prompt.includes(why));
    assert.equal(raw.entries.length,6);
    const review={sources:[],output:{rejectedIds:[],reasons:[],referenceIds:raw.entries.map(e=>e.id)}};
    assert.deepEqual(assembleKnowledge({audience,review},"SWTOR").entries,[]);
  }
});
