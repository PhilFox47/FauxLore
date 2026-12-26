import test from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { initSchema } from "../db/schema";
import { createFlavorLibrary } from "./flavorLibrary";
import { createCodexService, normalizeFlavorTexts } from "./codex";

test("Sovereign is not mistaken for IGN, while IGN coverage is still filtered", () => {
  const memories = normalizeFlavorTexts([
    { text: "I am the vanguard of your destruction.", kind: "quote", scope: "work", attribution: "Sovereign", why: "Confrontation on Virmire." },
  ], { enforceDiversity: true });
  assert.equal(memories.length, 1);
  assert.equal(memories[0].kind, "quote");

  const external = normalizeFlavorTexts([
    { text: "This is something an IGN journalist said in a review.", kind: "quote", scope: "work", attribution: "IGN review" },
  ], { enforceDiversity: true });
  assert.deepEqual(external, []);
});

test("Mass Effect sample keeps a real quote and one diverse Mako memory", () => {
  const memories = normalizeFlavorTexts([
    { text: "I want you to try.", kind: "quote", scope: "work", attribution: "Urdnot Wrex", why: "Wrex meets a threat of arrest." },
    { text: "I am the vanguard of your destruction.", kind: "quote", scope: "work", attribution: "Sovereign", why: "Confrontation on Virmire." },
    { text: "*Ascending vertical cliff face noises*", kind: "joke", scope: "work", why: "A fan's Mako impression." },
    { text: "BOOM", kind: "joke", scope: "work", why: "A fan's favorite Mako quote." },
  ], { enforceDiversity: true });
  assert.equal(memories.length, 3);
  assert.equal(memories.filter(m => m.kind === "quote").length, 2);
  assert.ok(memories.some(m => m.text.includes("cliff face")));
  assert.ok(!memories.some(m => m.text === "BOOM"));
});

test("fresh references need a documented connection, older libraries remain readable",()=>{
  const scenes = ["Rumi attacks a mannequin at the secret meeting","Zoey's eyes turn into popcorn",
    "The tiger and the stubborn plant pot"].map(text=>({text,kind:"reference",why:"A visual gag."}));
  assert.equal(normalizeFlavorTexts(scenes).length,3);
  assert.deepEqual(normalizeFlavorTexts(scenes,{enforceDiversity:true}),[]);
  const expanded = normalizeFlavorTexts(scenes,{
    enforceDiversity:true,existingReferences:new Set([scenes[0].text]),
  });
  assert.deepEqual(expanded.map(m=>m.text),[scenes[0].text]);
  const valid = ["insider","background","fandom"].map((referenceType,i)=>({
    text:["The red door club strikes again.","The station clock borrows its face from a 1920 railway poster.",
      "Fans still disagree over whether the narrator ever left home."][i],
    kind:"reference",scope:"work",referenceType,topic:referenceType,
    why:["Fan shorthand for failed speedruns","Production sketch commentary","Recurring ending debate"][i],
  }));
  const options={enforceDiversity:true};
  assert.deepEqual(normalizeFlavorTexts(normalizeFlavorTexts(valid,options),options),valid);
});

test("old Codex and library reads hide indirect dialogue without modifying saved data",()=>{
  const db=new Database(":memory:");
  try {
    initSchema(db);
    const flavorTexts=[
      {kind:"reference" as const,text:"The Sith Warrior compliments Baras's lungs."},
      {kind:"quote" as const,text:"Murder and mayhem await."},
      {kind:"reference" as const,text:"Fans debate whether the hero should have lost."},
    ];
    const data=JSON.stringify({flavorTexts});
    db.exec("INSERT INTO media(id,userId,title,mediaType,status) VALUES('m','u','Game','Game','Completed')");
    db.prepare(`INSERT INTO media_codex(id,userId,mediaId,titleKey,title,mediaType,data,createdAt,updatedAt)
      VALUES('c','u','m','key','Game','Game',?,'now','now')`).run(data);
    const library=createFlavorLibrary({db});
    library.writeEarned("u","m","Game","Game",flavorTexts);
    const saved=createCodexService({db}).getCodexRow("u",{mediaId:"m"});
    assert.deepEqual(saved?.data?.flavorTexts,flavorTexts.slice(1));
    assert.deepEqual(library.readFor("u").Game.map(m=>m.quote).sort(),flavorTexts.slice(1).map(m=>m.text).sort());
    assert.deepEqual(db.prepare("SELECT data FROM media_codex").get(),{data});
  } finally {db.close();}
});
