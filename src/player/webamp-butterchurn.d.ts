// webamp 2.3.1 points the "./butterchurn" entry to a types file that does not
// exist in the package (built/types/js/butterchurn.d.ts). The bundle exports the
// same class as "webamp" with Milkdrop wired in, so we declare it as such.
declare module "webamp/butterchurn" {
  import Webamp from "webamp";
  export default Webamp;
  export type * from "webamp";
}
