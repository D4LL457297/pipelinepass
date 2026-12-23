package example;

import static io.restassured.RestAssured.given;
import static org.hamcrest.CoreMatchers.is;

import io.quarkus.test.junit.QuarkusTest;
import org.junit.jupiter.api.Test;

@QuarkusTest
class RootTest {
    @Test
    void answersOk() {
        given().when().get("/").then().statusCode(200).body(is("ok\n"));
    }
}
