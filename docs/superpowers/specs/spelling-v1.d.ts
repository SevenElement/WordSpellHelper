// 一期模块边界草案。跨模块调用依赖这些类型；实现可拆文件。
export type Id = string;
export type Level = "low" | "medium" | "high";
export type Four<T> = readonly [T, T, T, T];
export type BlankResult = "firstTry" | "afterRetry" | "revealed";
export type Phase = "answer" | "awaitReveal" | "review" | "finished" | "endedEarly";
export type FailCode = "INVALID_INPUT" | "NAME_TAKEN" | "NOT_FOUND" | "EMPTY_POOL"
  | "ACTIVE_SESSION" | "STALE_WRITE" | "OTHER_WRITER" | "INVALID_ACTION"
  | "STORAGE_FAILED" | "BAD_BACKUP" | "NEWER_FORMAT" | "ALREADY_RESTORED";
export type Result<T> = {ok:true; value:T} | {ok:false; code:FailCode; message:string};
export interface SchoolWord {word:string; meaning?:string}
export interface SchoolCatalog {schemaVersion:1; words:SchoolWord[]}
export interface Profile {id:Id; nickname:string; nameKey:string; generation:Id; lastLevel:Level; activeSession:Id|null}
export interface ProfileRef {profileId:Id; generation:Id}
export interface ProfileWord extends SchoolWord {enabled:boolean; source:"school"|"personal"}
export interface WordPreview {line:number; raw:string; entry?:SchoolWord; status:"new"|"duplicate"|"invalid"; reason?:string}
export interface Blank {start:number; length:number; answer:string; options:Four<string>; practicePoint:string}
export interface Variant {id:Id; word:string; level:Level; blanks:readonly Blank[]; rulesVersion:number}
export interface Generation {variants:Variant[]; skipped:Partial<Record<Level,"noVerifiedVariant"|"ambiguous"|"insufficientOptions">>}
export interface RuleSet {version:number; reviewed:readonly Variant[]}
export interface Question extends Variant {questionId:Id; meaning?:string}
export interface Attempt {sessionId:Id; opId:Id; questionId:Id; blankIndex:number; ordinal:1|2; choice:string; correct:boolean}
export interface WordResult {readonly questionId:Id; readonly blanks:readonly BlankResult[]; readonly points:number}
export interface Mistake {word:string; start:number; length:number; variantId:Id; lastPracticedAt:number; pending:boolean}
export interface Session {
  id:Id; profileId:Id; level:Level; questions:Question[]; questionIndex:number; blankIndex:number;
  phase:Phase; currentBlanks:BlankResult[]; completedWords:WordResult[]; elapsedMs:number;
  writeVersion:number; feedRevision:number; startedAt:number; endedAt:number|null;
}
export type Action = {kind:"choose"; choice:string} | {kind:"reveal"|"next"|"finish"|"endEarly"|"checkpoint"};
export interface WriteContext extends ProfileRef {writerId:Id; sessionId:Id; expectedVersion:number}
export interface Command extends WriteContext {opId:Id; questionId:Id; blankIndex:number|null; action:Action; elapsedDeltaMs:number}
// null 表示开局时预期没有活动局；非空时只替换用户看到并确认的这一版本。
export type ExpectedActive = {sessionId:Id; writeVersion:number} | null;
export interface ResumeView {progress:Progress; canWrite:boolean}
export interface Coverage {level:Level; eligibleWordCount:number; skipped:Array<{word:string; reason:NonNullable<Generation["skipped"][Level]>}>}
export type OperationInput = Pick<Command,"questionId"|"blankIndex"|"expectedVersion"|"elapsedDeltaMs"|"action">
  | {action:{kind:"start"; level:Level; expectedActive:ExpectedActive}};
export interface Operation {opId:Id; sessionId:Id; input:OperationInput; resultingVersion:number}
export interface Progress {session:Session; attempts:Attempt[]; mistakes:Mistake[]}
export interface Change {session:Session; attempt?:Attempt; mistakes:Mistake[]; notifyGame:boolean}
export interface Clock {nowMs():number; monotonicMs():number}
export interface Generator {
  previewText(text:string, existing:readonly ProfileWord[]):WordPreview[];
  generate(entry:SchoolWord, rules:RuleSet):Generation;
  draw(words:readonly ProfileWord[], variants:readonly Variant[], mistakes:readonly Mistake[],
       seenVariantIds:ReadonlySet<Id>, level:Level, random:()=>number, newId:()=>Id):Result<Question[]>;
}
export interface PracticeEngine {apply(progress:Readonly<Progress>, command:Command, nowMs:number):Result<Change>}
export type SaveMode = "browser"|"manual";
export interface ProfileArchive {
  format:"WordSpellHelper.profile"; version:1; exportedAt:number;
  profile:Omit<Profile,"generation">; words:ProfileWord[]; variants:Variant[]; sessions:Session[];
  attempts:Attempt[]; operations:Operation[]; mistakes:Mistake[];
}
export interface BackupPreview {archive:ProfileArchive; wordCount:number; sessionCount:number; sameIdExists:boolean}
export interface Ranking {rank:number; sessionId:Id; score:number; seconds:number; endedAt:number}
export interface LocalApp {
  open():Promise<Result<{mode:SaveMode; profiles:Profile[]}>>;
  createProfile(nickname:string):Promise<Result<Profile>>;
  selectProfile(id:Id):Promise<Result<Profile>>;
  listWords(ref:ProfileRef):Promise<Result<ProfileWord[]>>;
  importWords(ref:ProfileRef, entries:readonly SchoolWord[]):Promise<Result<{added:number; duplicates:number}>>;
  setWordEnabled(ref:ProfileRef, word:string, enabled:boolean):Promise<Result<void>>;
  coverage(ref:ProfileRef):Promise<Result<Coverage[]>>;
  start(ref:ProfileRef, level:Level, expectedActive:ExpectedActive, opId:Id, writerId:Id):Promise<Result<Session>>;
  detail(ref:ProfileRef, sessionId:Id):Promise<Result<{session:Session; attempts:Attempt[]}>>;
  resume(ref:ProfileRef, sessionId:Id, writerId:Id):Promise<Result<ResumeView>>;
  takeOver(ref:ProfileRef, sessionId:Id, writerId:Id, expectedVersion:number):Promise<Result<Session>>;
  commit(command:Command):Promise<Result<Session>>;
  ranks(ref:ProfileRef, level:Level, questionCount:number):Promise<Result<Ranking[]>>;
  history(ref:ProfileRef):Promise<Result<Session[]>>;
  exportProfile(ref:ProfileRef):Promise<Result<ProfileArchive>>;
  inspectBackup(raw:string):Promise<Result<BackupPreview>>;
  restore(backup:BackupPreview, target:{kind:"new"}|{kind:"replace"; ref:ProfileRef}, nickname:string):Promise<Result<Profile>>;
}
export interface PracticeSnapshot {
  readonly version:1; readonly sessionId:Id; readonly revision:number; readonly difficulty:Level;
  readonly questionCount:number; readonly phase:Exclude<Phase,"awaitReveal">;
  readonly questionNumber:number|null; readonly completedWords:readonly WordResult[];
}
export interface PracticeFeed {subscribe(listener:(state:PracticeSnapshot)=>void):()=>void}
export type MountGame = (host:HTMLElement,feed:PracticeFeed)=>()=>void;
