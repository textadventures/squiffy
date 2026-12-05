import { PluginHost, SquiffyPlugin } from "../types.plugins.js";
import Handlebars from "handlebars";
import type { HelperOptions, SafeString } from "handlebars";

export function RandomPlugin() : SquiffyPlugin {
    return {
        name: "random",
        init(squiffy: PluginHost) {
            // From an array, {{random (array "a" "b")}}, or from the items themselves,
            // {{random "a" "b"}}, which is easy to write by mistake for the first (#720)
            squiffy.registerHelper("random", (...args: unknown[]) => {
                const options = args.pop() as HelperOptions;
                if (!args.length) {
                    throw new Error("random needs some items to choose from, such as {{random \"heads\" \"tails\"}}");
                }
                // Arrays are flattened, so they can be given with items too. An array that's empty,
                // such as a list of passages with a tag that none has yet, gives nothing.
                const items = args.flat() as (string | SafeString | undefined | null)[];
                if (items.some(i => i === undefined || i === null)) {
                    // A word without quotes is an attribute's name, and this one isn't set
                    throw new Error("random was given an attribute that isn't set. To choose from words, put them in quotes: {{random \"heads\" \"tails\"}}");
                }
                if (!items.length) return "";
                const stringItems = items.map(i => i!.toString());
                const randomIndex = Math.floor(Math.random() * stringItems.length);
                const item = stringItems[randomIndex];

                const attribute = options.hash.set as string || "";
                if (attribute) {
                    squiffy.set(attribute, item);
                }
                return new Handlebars.SafeString(item);
            });
        }
    };
}
